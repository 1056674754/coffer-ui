import React from "react";

type IconProps = React.SVGProps<SVGSVGElement>;

function Svg({ children, ...rest }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function UndoOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5.5 3.5 2.5 6.5l3 3" />
      <path d="M3 6.5h6.2a3.6 3.6 0 0 1 0 7.2H7" />
    </Svg>
  );
}

export function RedoOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m10.5 3.5 3 3-3 3" />
      <path d="M13 6.5H6.8a3.6 3.6 0 0 0 0 7.2H9" />
    </Svg>
  );
}

export function CheckOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m3 8.2 3.2 3.3L13 4.5" />
    </Svg>
  );
}

export function ClearOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5.8 12.5h7" />
      <path d="m3.2 9.6 4.8-4.8a1 1 0 0 1 1.4 0l3 3a1 1 0 0 1 0 1.4l-4.8 4.8H4.5L3.2 11a1 1 0 0 1 0-1.4Z" />
    </Svg>
  );
}

export function EditOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M10.8 2.8 13.2 5.2 5.7 12.7 2.8 13.2l.5-2.9 7.5-7.5Z" />
    </Svg>
  );
}

export function HighlightOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.8 3.2 12.8 6.2 7 12H4l-1-1 6.8-7.8Z" />
      <path d="M4 14h8" strokeWidth="2.2" />
    </Svg>
  );
}

export function DownOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m4 6 4 4 4-4" />
    </Svg>
  );
}

export function MinusOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 8h10" />
    </Svg>
  );
}

export function PlusOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 3v10M3 8h10" />
    </Svg>
  );
}

export function PictureOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="m3 11 3.2-3 2.3 2 2.2-2.4L13 11" />
      <circle cx="6" cy="6" r="1" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function TableOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="2.8" width="12" height="10.4" rx="1.2" />
      <path d="M2 6.4h12M2 9.7h12M6 2.8v10.4M10 2.8v10.4" />
    </Svg>
  );
}

export function VideoCameraOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="1.8" y="4" width="8.6" height="8" rx="1.4" />
      <path d="m10.4 7 3.8-2v6l-3.8-2" />
    </Svg>
  );
}

export function BarChartOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 13.5h11" />
      <path d="M4.5 12V8M8 12V4M11.5 12V6" strokeWidth="2" />
    </Svg>
  );
}

export function FontSizeOutlined(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 12.5 6 4l3.5 8.5M3.7 10h4.6M10 12.5l2.2-5 2.2 5M10.8 11h2.9" />
    </Svg>
  );
}

export function BoldOutlined(props: IconProps) {
  return (
    <span aria-hidden style={{ fontWeight: 700, fontFamily: "Georgia, serif", lineHeight: 1, ...props.style }}>
      B
    </span>
  );
}
export function ItalicOutlined(props: IconProps) {
  return (
    <span aria-hidden style={{ fontStyle: "italic", fontFamily: "Georgia, serif", lineHeight: 1, ...props.style }}>
      I
    </span>
  );
}
export function UnderlineOutlined(props: IconProps) {
  return (
    <span aria-hidden style={{ textDecoration: "underline", lineHeight: 1, ...props.style }}>
      U
    </span>
  );
}
export function StrikethroughOutlined(props: IconProps) {
  return (
    <span aria-hidden style={{ textDecoration: "line-through", lineHeight: 1, ...props.style }}>
      S
    </span>
  );
}
