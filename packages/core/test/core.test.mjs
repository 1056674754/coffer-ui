import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CORE_PACKAGE_NAME } from "../dist/index.js";

test("core package loads", () => {
  assert.equal(CORE_PACKAGE_NAME, "@coffer-ui/core");
});

const css = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");

test("tokens.css defines the Coffer dark palette", () => {
  const required = [
    "--cf-bg",
    "--cf-bg-2",
    "--cf-bg-3",
    "--cf-line",
    "--cf-line-2",
    "--cf-text",
    "--cf-text-dim",
    "--cf-text-faint",
    "--cf-accent",
    "--cf-accent-2",
    "--cf-danger",
    "--cf-r-md",
    "--cf-font-sans",
  ];
  for (const token of required) {
    assert.ok(css.includes(`${token}:`), `missing ${token}`);
  }
});

test("tokens match the Coffer shell values", () => {
  assert.ok(css.includes("--cf-bg: #111111"));
  assert.ok(css.includes("--cf-accent: #e5e5e5"));
  assert.ok(css.includes("--cf-text: #f0f0f0"));
});
