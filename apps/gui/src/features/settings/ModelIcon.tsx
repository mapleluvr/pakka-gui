import type { SVGProps } from "react";
export function ModelIcon({
  name,
  ...props
}: SVGProps<SVGSVGElement> & { name: "back" | "lock" | "arrow" | "warning" }) {
  const paths = {
    back: "M19 12H5m7-7-7 7 7 7",
    arrow: "M5 12h14m-7-7 7 7-7 7",
    lock: "M6 11h12v10H6z M8 11V7a4 4 0 0 1 8 0v4",
    warning: "m12 3 10 18H2z M12 9v5m0 3h.01",
  };
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d={paths[name]} />
    </svg>
  );
}
