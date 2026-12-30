//! Small dependency-free formula evaluator for bitable `formula` fields.
//!
//! Supported syntax (subset of Feishu / Excel style):
//! - numbers, quoted strings, TRUE/FALSE/NULL
//! - field references `{字段名}` or `{fld_xxx}` (resolved by the caller)
//! - arithmetic `+ - * / %`, unary `-`, string concat `&`
//! - comparisons `= == != <> > >= < <=`, logical `AND/OR` (`&& || ! NOT`)
//! - functions: SUM, AVG, MIN, MAX, COUNT, ROUND, ABS, IF, CONCAT, LEN,
//!   UPPER, LOWER, COALESCE, TODAY (ms timestamp)
//!
//! Evaluation returns `Value::Null` for invalid references or errors so a
//! malformed formula never breaks a query.

use serde_json::{json, Number, Value};

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Num(f64),
    Str(String),
    Ident(String),
    LParen,
    RParen,
    Comma,
    Op(String),
}

fn tokenize(input: &str) -> Result<Vec<Token>, String> {
    let chars: Vec<char> = input.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        match c {
            '(' => { out.push(Token::LParen); i += 1; }
            ')' => { out.push(Token::RParen); i += 1; }
            ',' => { out.push(Token::Comma); i += 1; }
            '{' => {
                let mut j = i + 1;
                let mut name = String::new();
                while j < chars.len() && chars[j] != '}' {
                    name.push(chars[j]);
                    j += 1;
                }
                if j >= chars.len() {
                    return Err("unterminated field reference".into());
                }
                out.push(Token::Ident(name.trim().to_string()));
                i = j + 1;
            }
            '"' | '\'' => {
                let quote = c;
                let mut j = i + 1;
                let mut s = String::new();
                while j < chars.len() && chars[j] != quote {
                    if chars[j] == '\\' && j + 1 < chars.len() {
                        j += 1;
                    }
                    s.push(chars[j]);
                    j += 1;
                }
                if j >= chars.len() {
                    return Err("unterminated string".into());
                }
                out.push(Token::Str(s));
                i = j + 1;
            }
            '0'..='9' | '.' => {
                let mut j = i;
                let mut s = String::new();
                while j < chars.len() && (chars[j].is_ascii_digit() || chars[j] == '.') {
                    s.push(chars[j]);
                    j += 1;
                }
                let n: f64 = s.parse().map_err(|_| format!("invalid number {s}"))?;
                out.push(Token::Num(n));
                i = j;
            }
            '=' | '!' | '<' | '>' | '&' | '|' => {
                let mut op = String::new();
                op.push(c);
                if i + 1 < chars.len() && matches!(chars[i + 1], '=' | '&' | '|' | '>') {
                    let nxt = chars[i + 1];
                    if (c == '<' && nxt == '>') || (c == '!' && nxt == '=') || (c == '=' && nxt == '=') || (c == '&' && nxt == '&') || (c == '|' && nxt == '|') || (c == '>' && nxt == '=') || (c == '<' && nxt == '=') {
                        op.push(nxt);
                        i += 1;
                    }
                }
                out.push(Token::Op(op));
                i += 1;
            }
            '+' | '-' | '*' | '/' | '%' => {
                out.push(Token::Op(c.to_string()));
                i += 1;
            }
            _ if c.is_alphabetic() || c == '_' || c == '$' => {
                let mut j = i;
                let mut s = String::new();
                while j < chars.len() && (chars[j].is_alphanumeric() || chars[j] == '_' || chars[j] == '$' || chars[j] == '.') {
                    s.push(chars[j]);
                    j += 1;
                }
                out.push(Token::Ident(s.trim_start_matches('$').to_string()));
                i = j;
            }
            _ => return Err(format!("unexpected character {c}")),
        }
    }
    Ok(out)
}

struct Parser<F: FnMut(&str) -> Value> {
    tokens: Vec<Token>,
    pos: usize,
    lookup: F,
}

impl<F: FnMut(&str) -> Value> Parser<F> {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }
    fn next(&mut self) -> Option<Token> {
        let t = self.tokens.get(self.pos).cloned();
        if t.is_some() {
            self.pos += 1;
        }
        t
    }
    fn eat_op(&mut self, ops: &[&str]) -> Option<String> {
        if let Some(Token::Op(op)) = self.peek() {
            if ops.contains(&op.as_str()) {
                let op = op.clone();
                self.pos += 1;
                return Some(op);
            }
        }
        None
    }
    fn parse(&mut self) -> Result<Value, String> {
        let v = self.parse_or()?;
        if self.pos < self.tokens.len() {
            return Err("trailing tokens".into());
        }
        Ok(v)
    }
    fn parse_or(&mut self) -> Result<Value, String> {
        let mut left = self.parse_and()?;
        loop {
            let is_or = matches!(self.peek(), Some(Token::Ident(s)) if s.eq_ignore_ascii_case("OR"))
                || self.eat_op(&["||"]).is_some();
            if !is_or {
                break;
            }
            if matches!(self.peek(), Some(Token::Ident(s)) if s.eq_ignore_ascii_case("OR")) {
                self.pos += 1;
            }
            let right = self.parse_and()?;
            left = json!(truthy(&left) || truthy(&right));
        }
        Ok(left)
    }
    fn parse_and(&mut self) -> Result<Value, String> {
        let mut left = self.parse_cmp()?;
        loop {
            let is_and = matches!(self.peek(), Some(Token::Ident(s)) if s.eq_ignore_ascii_case("AND"))
                || self.eat_op(&["&&"]).is_some();
            if !is_and {
                break;
            }
            if matches!(self.peek(), Some(Token::Ident(s)) if s.eq_ignore_ascii_case("AND")) {
                self.pos += 1;
            }
            let right = self.parse_cmp()?;
            left = json!(truthy(&left) && truthy(&right));
        }
        Ok(left)
    }
    fn parse_cmp(&mut self) -> Result<Value, String> {
        let mut left = self.parse_concat()?;
        while let Some(op) = self.eat_op(&["=", "==", "!=", "<>", ">", ">=", "<", "<="]) {
            let right = self.parse_concat()?;
            left = json!(compare(&left, &right, &op));
        }
        Ok(left)
    }
    fn parse_concat(&mut self) -> Result<Value, String> {
        let mut left = self.parse_add()?;
        while self.eat_op(&["&"]).is_some() {
            let right = self.parse_add()?;
            left = json!(format!("{}{}", as_text(&left), as_text(&right)));
        }
        Ok(left)
    }
    fn parse_add(&mut self) -> Result<Value, String> {
        let mut left = self.parse_mul()?;
        while let Some(op) = self.eat_op(&["+", "-"]) {
            let right = self.parse_mul()?;
            let a = as_num(&left).unwrap_or(0.0);
            let b = as_num(&right).unwrap_or(0.0);
            left = number_value(if op == "+" { a + b } else { a - b });
        }
        Ok(left)
    }
    fn parse_mul(&mut self) -> Result<Value, String> {
        let mut left = self.parse_unary()?;
        while let Some(op) = self.eat_op(&["*", "/", "%"]) {
            let right = self.parse_unary()?;
            let a = as_num(&left).unwrap_or(0.0);
            let b = as_num(&right).unwrap_or(0.0);
            let v = match op.as_str() {
                "*" => a * b,
                "/" => if b == 0.0 { return Ok(Value::Null) } else { a / b },
                _ => if b == 0.0 { return Ok(Value::Null) } else { a % b },
            };
            left = number_value(v);
        }
        Ok(left)
    }
    fn parse_unary(&mut self) -> Result<Value, String> {
        if self.eat_op(&["-"]).is_some() {
            let v = self.parse_unary()?;
            return Ok(number_value(-as_num(&v).unwrap_or(0.0)));
        }
        if self.eat_op(&["+"]).is_some() {
            return self.parse_unary();
        }
        if self.eat_op(&["!"]).is_some()
            || matches!(self.peek(), Some(Token::Ident(s)) if s.eq_ignore_ascii_case("NOT"))
        {
            if matches!(self.peek(), Some(Token::Ident(s)) if s.eq_ignore_ascii_case("NOT")) {
                self.pos += 1;
            }
            let v = self.parse_unary()?;
            return Ok(json!(!truthy(&v)));
        }
        self.parse_primary()
    }
    fn parse_primary(&mut self) -> Result<Value, String> {
        match self.next() {
            Some(Token::Num(n)) => Ok(number_value(n)),
            Some(Token::Str(s)) => Ok(Value::String(s)),
            Some(Token::LParen) => {
                let v = self.parse_or()?;
                if self.next() != Some(Token::RParen) {
                    return Err("missing )".into());
                }
                Ok(v)
            }
            Some(Token::Ident(name)) => {
                if self.peek() == Some(&Token::LParen) {
                    self.pos += 1;
                    let mut args = Vec::new();
                    if self.peek() != Some(&Token::RParen) {
                        loop {
                            args.push(self.parse_or()?);
                            if self.peek() == Some(&Token::Comma) {
                                self.pos += 1;
                                continue;
                            }
                            break;
                        }
                    }
                    if self.next() != Some(Token::RParen) {
                        return Err("missing ) after call".into());
                    }
                    Ok(call_fn(&name, &args))
                } else {
                    Ok(match name.to_ascii_uppercase().as_str() {
                        "TRUE" => Value::Bool(true),
                        "FALSE" => Value::Bool(false),
                        "NULL" => Value::Null,
                        _ => (self.lookup)(&name),
                    })
                }
            }
            _ => Err("unexpected token".into()),
        }
    }
}

fn call_fn(name: &str, args: &[Value]) -> Value {
    let upper = name.to_ascii_uppercase();
    let flatten = |vals: &[Value]| -> Vec<Value> {
        vals.iter()
            .flat_map(|v| match v {
                Value::Array(a) => a.clone(),
                other => vec![other.clone()],
            })
            .collect()
    };
    match upper.as_str() {
        "SUM" => number_value(flatten(args).iter().filter_map(as_num).sum()),
        "AVG" | "AVERAGE" => {
            let nums: Vec<f64> = flatten(args).iter().filter_map(as_num).collect();
            if nums.is_empty() { Value::Null } else { number_value(nums.iter().sum::<f64>() / nums.len() as f64) }
        }
        "MIN" => {
            let nums: Vec<f64> = flatten(args).iter().filter_map(as_num).collect();
            nums.into_iter().reduce(f64::min).map(number_value).unwrap_or(Value::Null)
        }
        "MAX" => {
            let nums: Vec<f64> = flatten(args).iter().filter_map(as_num).collect();
            nums.into_iter().reduce(f64::max).map(number_value).unwrap_or(Value::Null)
        }
        "COUNT" => json!(flatten(args).iter().filter(|v| !v.is_null() && **v != json!("")).count()),
        "ROUND" => {
            let n = args.first().and_then(as_num).unwrap_or(0.0);
            let d = args.get(1).and_then(as_num).unwrap_or(0.0).round() as i32;
            let m = 10f64.powi(d);
            number_value((n * m).round() / m)
        }
        "ABS" => number_value(args.first().and_then(as_num).unwrap_or(0.0).abs()),
        "IF" => {
            if truthy(args.first().unwrap_or(&Value::Null)) {
                args.get(1).cloned().unwrap_or(Value::Null)
            } else {
                args.get(2).cloned().unwrap_or(Value::Null)
            }
        }
        "CONCAT" | "CONCATENATE" => Value::String(args.iter().map(as_text).collect::<Vec<_>>().join("")),
        "LEN" => json!(as_text(args.first().unwrap_or(&Value::Null)).chars().count()),
        "UPPER" => Value::String(as_text(args.first().unwrap_or(&Value::Null)).to_uppercase()),
        "LOWER" => Value::String(as_text(args.first().unwrap_or(&Value::Null)).to_lowercase()),
        "COALESCE" => args.iter().find(|v| !v.is_null() && **v != json!("")).cloned().unwrap_or(Value::Null),
        "TODAY" => json!(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)),
        _ => Value::Null,
    }
}

fn number_value(n: f64) -> Value {
    if !n.is_finite() {
        return Value::Null;
    }
    if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0 {
        Value::Number(Number::from(n as i64))
    } else {
        Number::from_f64(n).map(Value::Number).unwrap_or(Value::Null)
    }
}

fn as_num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
}

fn as_text(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        other => other.to_string(),
    }
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().unwrap_or(0.0) != 0.0,
        Value::String(s) => !s.is_empty() && !s.eq_ignore_ascii_case("false") && s != "0",
        Value::Array(a) => !a.is_empty(),
        Value::Object(_) => true,
    }
}

fn compare(a: &Value, b: &Value, op: &str) -> bool {
    let (x, y) = match (as_num(a), as_num(b)) {
        (Some(x), Some(y)) => (x, y),
        _ => {
            // Strings compare lexicographically; equality stays structural-ish via text.
            let sa = as_text(a);
            let sb = as_text(b);
            match op {
                "=" | "==" => return sa == sb,
                "!=" | "<>" => return sa != sb,
                ">" => return sa > sb,
                ">=" => return sa >= sb,
                "<" => return sa < sb,
                "<=" => return sa <= sb,
                _ => return false,
            }
        }
    };
    match op {
        "=" | "==" => (x - y).abs() < f64::EPSILON,
        "!=" | "<>" => (x - y).abs() >= f64::EPSILON,
        ">" => x > y,
        ">=" => x >= y,
        "<" => x < y,
        "<=" => x <= y,
        _ => false,
    }
}

/// Evaluate a formula expression. `lookup(name_or_id)` resolves field references.
pub fn evaluate<F: FnMut(&str) -> Value>(expr: &str, lookup: F) -> Value {
    let tokens = match tokenize(expr) {
        Ok(t) => t,
        Err(_) => return Value::Null,
    };
    if tokens.is_empty() {
        return Value::Null;
    }
    let mut parser = Parser { tokens, pos: 0, lookup };
    parser.parse().unwrap_or(Value::Null)
}
