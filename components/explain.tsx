import { CircleHelp } from "lucide-react";
// A small disclosure next to a term: works with mouse, keyboard and touch
// without JavaScript, and stays readable when expanded.
export function Explain({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <details className="explain">
      <summary aria-label={label} title={label}>
        <CircleHelp size={15} aria-hidden />
      </summary>
      <div className="explain-body">{children}</div>
    </details>
  );
}
export function MedianExplain() {
  return (
    <Explain label="Hvað er miðgildi?">
      <strong>Miðgildi</strong> er miðjutalan: helmingur sala var á lægra verði
      og helmingur á hærra. Fáar mjög dýrar eða ódýrar eignir hnika því minna en
      meðaltali. Tölur byggðar á færri en 5 sölum eru ekki birtar.
    </Explain>
  );
}
