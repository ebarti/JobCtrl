import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../shared/ui/select.js";

export function PracticeSelect({ label, value, options, onChange, placeholder = "Choose an option" }: {
  label: string; value: string; options: readonly { value: string; label: string }[];
  onChange: (value: string) => void; placeholder?: string;
}) {
  return <div className="grid gap-1"><span data-typography="label">{label}</span>
    <Select value={value} onValueChange={(next) => onChange(next ?? "")}>
      <SelectTrigger aria-label={label} className="w-full"><SelectValue>{options.find((item) => item.value === value)?.label ?? placeholder}</SelectValue></SelectTrigger>
      <SelectContent>{options.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}
