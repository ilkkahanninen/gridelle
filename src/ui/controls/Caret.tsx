/** A caret, pointing the way its button goes, or where a group's submenu opens. */
export function Caret({ to }: { to: "left" | "right" | "down" }) {
  const path = { left: "M7.5 2.5L3.5 6L7.5 9.5", right: "M4.5 2.5L8.5 6L4.5 9.5", down: "M2.5 4.5L6 8.5L9.5 4.5" }[to];
  return (
    <svg className="caret" viewBox="0 0 12 12" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}
