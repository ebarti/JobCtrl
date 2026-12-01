import { useState } from "react";

import { usePorts } from "../../shared/providers/PortsProvider.js";
import { Button } from "../../shared/ui/button.js";
import { useAcceptedMaterials, type AcceptedMaterialIdentity, type PacketFile } from "./client.js";

export function AcceptedMaterialHandoff({ identity }: { identity: AcceptedMaterialIdentity }) {
  const [open, setOpen] = useState(false);
  return <details className="resume-controls-disclosure" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Copy sections or download application packet</summary>
    {open ? <AcceptedSections identity={identity} /> : null}
  </details>;
}

function AcceptedSections({ identity }: { identity: AcceptedMaterialIdentity }) {
  const { clipboard } = usePorts();
  const { materials, packet } = useAcceptedMaterials(identity);
  const [copyStatus, setCopyStatus] = useState("");
  const [include, setInclude] = useState<PacketFile[]>(["pdf", "txt"]);
  const change = (file: PacketFile, selected: boolean) => {
    setInclude((current) => selected ? [...current, file] : current.filter((value) => value !== file));
  };
  const copy = async (section: { id: string; label: string; text: string }) => {
    const verified = await materials.refetch({ cancelRefetch: false });
    const current = verified.data?.sections.find((item) => item.id === section.id);
    if (!verified.isSuccess || verified.data?.sourceStatus !== "current" || current?.text !== section.text) {
      setCopyStatus("The accepted section could not be verified. Review the current resume before copying.");
      return;
    }
    try {
      await clipboard.write(current.text);
      setCopyStatus(`Copied ${section.label}.`);
    } catch {
      setCopyStatus(`Could not copy ${section.label}. You can select the text below.`);
    }
  };
  if (materials.isError) return <div className="resume-controls-body">
    <p role="alert">Could not verify the accepted materials. {materials.error.message}</p>
    <Button type="button" variant="outline" onClick={() => void materials.refetch()}>Check again</Button>
  </div>;
  if (!materials.data) return <p role="status">Checking accepted materials…</p>;

  const { revisionNumber, sections, sourceStatus } = materials.data;
  const unavailable = sourceStatus !== "current" || materials.isFetching;
  return <div className="resume-controls-body">
    <p role="status">Accepted revision {revisionNumber}. {sourceStatus === "stale"
      ? "Sources have changed. Review the resume before using these materials."
      : sourceStatus === "unknown" ? "Current sources could not be verified."
        : materials.isFetching ? "Checking sources…" : "Sources verified."}</p>
    {sections.map((section) => <section key={section.id} aria-label={section.label}>
      <h4>{section.label}</h4>
      <p className="whitespace-pre-wrap">{section.text}</p>
      <Button type="button" size="sm" variant="outline" disabled={unavailable}
        onClick={() => void copy(section)}>Copy {section.label}</Button>
    </section>)}
    {copyStatus ? <p role="status">{copyStatus}</p> : null}
    <fieldset disabled={unavailable || packet.isPending}>
      <legend>Include in application packet</legend>
      <label className="block"><input type="checkbox" checked={include.includes("pdf")}
        onChange={(event) => change("pdf", event.currentTarget.checked)} /> Accepted PDF</label>
      <label className="block"><input type="checkbox" checked={include.includes("txt")}
        onChange={(event) => change("txt", event.currentTarget.checked)} /> Accepted resume text</label>
      <Button type="button" size="sm" variant="outline" disabled={!include.length}
        onClick={() => packet.mutate(include)}>Download application packet</Button>
    </fieldset>
    {packet.isError ? <p role="alert">Could not download the application packet. {packet.error.message}</p> : null}
  </div>;
}
