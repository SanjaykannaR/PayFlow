"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { parseRupees, rupeeInput } from "../invoices/receivables";
import { describeNode, valueLabel, workflowPath, type Catalog, type Config, type Definition, type Field, type Node,
  type Options, type SavedWorkflow } from "./workflow-data";
import styles from "./workflows.module.css";

function useMutation() {
  const router = useRouter();
  const retry = useRef<{ signature: string; key: string } | null>(null);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function post<T>(endpoint: string, payload: object, idempotent = false): Promise<T | undefined> {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const body = JSON.stringify(payload);
      const signature = endpoint + body;
      if (idempotent && retry.current?.signature !== signature) retry.current = { signature, key: crypto.randomUUID() };
      const response = await fetch(endpoint, { method: "POST", body, headers: { "Content-Type": "application/json",
        ...(idempotent ? { "Idempotency-Key": retry.current!.key } : {}) } });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) throw new Error(typeof data?.message === "string" ? data.message : "The request could not be completed.");
      retry.current = null;
      return data as T;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request could not be completed.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { post, busy, error, setError, router };
}

function configInput(field: Field, value: string | number, change: (value: string | number) => void, managers: Catalog["managers"]) {
  if (field.type === "manager") return <select value={value} onChange={(event) => change(event.target.value)}>
    <option value="">{field.emptyLabel}</option>
    {value && managers.every((manager) => manager.id !== value) && <option value={value}>Unavailable manager</option>}
    {managers.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
  </select>;
  if (field.choices) return <select value={value} onChange={(event) => change(event.target.value)}>
    {field.choices.map((option) => <option key={option} value={option}>{valueLabel(option)}</option>)}
  </select>;
  return <input type={field.type === "number" ? "number" : field.type === "time" ? "time" : "text"}
    inputMode={field.type === "money" ? "decimal" : undefined} required value={value}
    min={field.type === "number" ? field.min : undefined} max={field.type === "number" ? field.max : undefined}
    maxLength={field.type === "text" ? field.max : undefined}
    onChange={(event) => change(event.target.value)} />;
}

const defaults = (kind: string, options: Options): Node => ({ kind, config: Object.fromEntries(
  options[kind].fields.map((field) => [field.key, field.type === "money" ? rupeeInput(String(field.default)) : field.default])) });
const toEditor = (node: Node, options: Options): Node => ({ ...node, config: Object.fromEntries(
  options[node.kind].fields.map((field) => [field.key, field.type === "money" ? rupeeInput(String(node.config[field.key])) : node.config[field.key]])) });
function typed(node: Node, options: Options): Node {
  return { kind: node.kind, config: Object.fromEntries(options[node.kind].fields.map((field) => {
    const value = node.config[field.key];
    return [field.key, field.type === "money" ? parseRupees(String(value)) : field.type === "number" ? Number(value) : value];
  })) };
}

function RuleNode({ node, options, label, managers, onChange, actions }: {
  node: Node; options: Options; label: string; managers: Catalog["managers"]; onChange: (node: Node) => void;
  actions?: React.ReactNode;
}) {
  return <div className={styles.node} data-kind={node.kind}>
    <div className={styles.header}><strong>{label}</strong><div className={styles.actions}>{actions}</div></div>
    <div className={styles.fields}>
      <label className={styles.field}>Type<select aria-label={label + " type"} value={node.kind}
        onChange={(event) => onChange(defaults(event.target.value, options))}>
        {Object.entries(options).map(([kind, option]) => <option key={kind} value={kind}>{option.label}</option>)}
      </select></label>
      {options[node.kind].fields.map((field) => <label key={field.key} className={styles.field}>{field.label}
        {configInput(field, node.config[field.key], (value) => onChange({ ...node, config: { ...node.config, [field.key]: value } }), managers)}
      </label>)}
    </div>
  </div>;
}

type Editable = Node & { editorId: number };
const base: Definition = { name: "", trigger: { kind: "invoice_created", config: {} }, conditions: [],
  steps: [{ kind: "create_task", config: { title: "Review invoice" } }] };

export function WorkflowEditor({ endpoint, catalog, saved, template }: {
  endpoint: string; catalog: Catalog; saved?: SavedWorkflow; template?: string;
}) {
  const starting = saved?.definition ?? catalog.templates.find(({ id }) => id === template)?.definition ?? base;
  const [name, setName] = useState(starting.name);
  const [trigger, setTrigger] = useState(() => toEditor(starting.trigger, catalog.triggers));
  const [conditions, setConditions] = useState<Editable[]>(() => starting.conditions.map((node, index) =>
    ({ ...toEditor(node, catalog.conditions), editorId: index })));
  const [steps, setSteps] = useState<Editable[]>(() => starting.steps.map((node, index) =>
    ({ ...toEditor(node, catalog.steps), editorId: 50 + index })));
  const nextId = useRef(100);
  const [facts, setFacts] = useState<Config>({});
  const [preview, setPreview] = useState<{ matched: boolean; matches: boolean[]; plan: Node[] }>();
  const [savedMessage, setSavedMessage] = useState("");
  const mutation = useMutation();

  function load(definition: Definition) {
    setName(definition.name);
    setTrigger(toEditor(definition.trigger, catalog.triggers));
    setConditions(definition.conditions.map((node) => ({ ...toEditor(node, catalog.conditions), editorId: nextId.current++ })));
    setSteps(definition.steps.map((node) => ({ ...toEditor(node, catalog.steps), editorId: nextId.current++ })));
    setPreview(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const test = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "preview";
    setPreview(undefined);
    setSavedMessage("");
    try {
      const definition = { name, trigger: typed(trigger, catalog.triggers),
        conditions: conditions.map((node) => typed(node, catalog.conditions)), steps: steps.map((node) => typed(node, catalog.steps)) };
      if (test) {
        const sample = Object.fromEntries([...new Set(conditions.map(({ kind }) => kind))].map((kind) => {
          const field = catalog.conditions[kind].fields[1];
          const sampleValue = facts[kind] ?? (kind === "outstandingPaise" ? "30000" : kind === "daysOverdue" ? 16 : field.default);
          return [kind, typed({ kind, config: { operator: "eq", value: sampleValue } }, catalog.conditions).config.value];
        }));
        const result = await mutation.post<NonNullable<typeof preview>>(endpoint + "/preview", { definition, facts: sample });
        if (result) setPreview(result);
        return;
      }
      const result = await mutation.post<{ id: string; version: number }>(saved ? endpoint + "/" + saved.id + "/edit" : endpoint,
        saved ? { version: saved.version, definition } : definition, !saved);
      if (result) {
        if (!saved) mutation.router.push(workflowPath + "/" + result.id);
        else {
          setSavedMessage("Version " + result.version + " saved.");
          mutation.router.refresh();
        }
      }
    } catch (cause) { mutation.setError(cause instanceof Error ? cause.message : "Check the rule values."); }
  }

  function shift(index: number, delta: number) {
    setPreview(undefined);
    setSteps((previous) => {
      const updated = [...previous];
      [updated[index], updated[index + delta]] = [updated[index + delta], updated[index]];
      return updated;
    });
  }

  return <form className={styles.stack} onSubmit={submit} onChange={() => setPreview(undefined)}>
    {!saved && <label className={styles.field}>Starter template
      <select defaultValue={template ?? ""} onChange={(event) =>
        load(catalog.templates.find(({ id }) => id === event.target.value)?.definition ?? base)}>
        <option value="">Blank workflow</option>
        {catalog.templates.map(({ id, definition }) => <option key={id} value={id}>{definition.name}</option>)}
      </select></label>}
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <label className={styles.field}>Workflow name<input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
      <RuleNode node={trigger} options={catalog.triggers} managers={catalog.managers} label="Trigger" onChange={setTrigger} />
    </section>
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <div className={styles.header}><h2>Conditions</h2><button className="secondary" type="button" disabled={conditions.length >= 12}
        onClick={() => {
          setPreview(undefined);
          setConditions([...conditions, { ...defaults("outstandingPaise", catalog.conditions), editorId: nextId.current++ }]);
        }}>
        <Plus size={16} aria-hidden="true" /> Add condition</button></div>
      <p className="text-muted">{conditions.length ? "All conditions must match." : "Every occurrence matches when there are no conditions."}</p>
      {conditions.map((condition, index) => <RuleNode key={condition.editorId} node={condition} options={catalog.conditions} managers={catalog.managers}
        label={"Condition " + (index + 1)}
        onChange={(node) => setConditions(conditions.map((existing) => existing.editorId === condition.editorId ? { ...node, editorId: existing.editorId } : existing))}
        actions={<button className={`secondary ${styles.iconButton}`} type="button" aria-label={"Remove condition " + (index + 1)}
          onClick={() => {
            setPreview(undefined);
            setConditions(conditions.filter(({ editorId }) => editorId !== condition.editorId));
          }}><Trash2 aria-hidden="true" /></button>} />)}
    </section>
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <div className={styles.header}><h2>Steps</h2><button className="secondary" type="button" disabled={steps.length >= 16}
        onClick={() => {
          setPreview(undefined);
          setSteps([...steps, { ...defaults("create_task", catalog.steps), editorId: nextId.current++ }]);
        }}>
        <Plus size={16} aria-hidden="true" /> Add step</button></div>
      {steps.map((step, index) => <RuleNode key={step.editorId} node={step} options={catalog.steps} managers={catalog.managers}
        label={"Step " + (index + 1)}
        onChange={(node) => setSteps(steps.map((existing) => existing.editorId === step.editorId ? { ...node, editorId: existing.editorId } : existing))}
        actions={<>
          <button className={`secondary ${styles.iconButton}`} type="button" aria-label={"Move step " + (index + 1) + " up"}
            disabled={index === 0} onClick={() => shift(index, -1)}><ArrowUp aria-hidden="true" /></button>
          <button className={`secondary ${styles.iconButton}`} type="button" aria-label={"Move step " + (index + 1) + " down"}
            disabled={index === steps.length - 1} onClick={() => shift(index, 1)}><ArrowDown aria-hidden="true" /></button>
          <button className={`secondary ${styles.iconButton}`} type="button" aria-label={"Remove step " + (index + 1)} disabled={steps.length === 1}
            onClick={() => {
              setPreview(undefined);
              setSteps(steps.filter(({ editorId }) => editorId !== step.editorId));
            }}><Trash2 aria-hidden="true" /></button>
        </>} />)}
    </section>
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Test with synthetic data</h2>
      <p className="text-muted">Preview the steps with sample values before activating the workflow.</p>
      <div className={styles.fields}>{[...new Set(conditions.map(({ kind }) => kind))].map((kind) => {
        const field = catalog.conditions[kind].fields[1];
        return <label key={kind} className={styles.field}>Sample {field.label.toLowerCase()}
          {configInput(field, facts[kind] ?? (kind === "outstandingPaise" ? "30000" : kind === "daysOverdue" ? 16 : field.default),
            (value) => setFacts({ ...facts, [kind]: value }), catalog.managers)}</label>;
      })}</div>
      <div className={styles.actions}><button type="submit" value="preview" className="secondary" disabled={mutation.busy}>Run dry test</button></div>
      {preview && <div role="status"><p>{preview.matched ? "Conditions matched. Planned steps:" : "Conditions did not match. No steps would run."}</p>
        {preview.matches.length > 0 && <p>{preview.matches.filter(Boolean).length} of {preview.matches.length} conditions matched.</p>}
        {preview.plan.length > 0 && <ol>{preview.plan.map((node, index) =>
          <li key={index}>{index + 1}. {describeNode(node, catalog.steps, catalog.managers)}</li>)}</ol>}</div>}
    </section>
    {mutation.error && <p role="alert">{mutation.error}</p>}
    {savedMessage && <p role="status">{savedMessage}</p>}
    <div className={styles.actions}><button type="submit" className="primary" disabled={mutation.busy}>{saved ? "Save version" : "Create workflow"}</button></div>
  </form>;
}

export function WorkflowActions({ endpoint, workflow }: { endpoint: string; workflow: SavedWorkflow }) {
  const mutation = useMutation();
  const path = endpoint + "/" + workflow.id;
  async function activation() {
    if (await mutation.post(path + "/activation", { version: workflow.version, active: !workflow.active })) mutation.router.refresh();
  }
  async function duplicate() {
    const copy = await mutation.post<{ id: string }>(path + "/duplicate", { version: workflow.version }, true);
    if (copy) mutation.router.push(workflowPath + "/" + copy.id);
  }
  return <div className={styles.stack}><div className={styles.actions}>
    <button type="button" className={workflow.active ? "secondary" : "primary"} onClick={activation} disabled={mutation.busy}>
      {workflow.active ? "Deactivate" : "Activate"}</button>
    <button type="button" className="secondary" onClick={duplicate} disabled={mutation.busy}>Duplicate</button>
  </div>{mutation.error && <p role="alert">{mutation.error}</p>}</div>;
}

export function CancelExecution({ endpoint }: { endpoint: string }) {
  const mutation = useMutation();
  return <div className={styles.stack}><div className={styles.actions}><button type="button" className="secondary" disabled={mutation.busy}
    onClick={async () => { if (await mutation.post(endpoint + "/cancel", {})) mutation.router.refresh(); }}>
    Cancel execution</button></div>{mutation.error && <p role="alert">{mutation.error}</p>}</div>;
}
