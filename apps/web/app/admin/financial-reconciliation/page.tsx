"use client";

import { useState } from "react";

type Row = Record<string, unknown>;

type Register = {
  location: {
    id: string;
    code: string;
    name: string;
  };
  cutoverAt: string;
  coverage: Row[];
  evidence: Row[];
  events: Row[];
  eventSummary: Row[];
  unresolved: Row[];
  unresolvedCount: number;
  journals: Row;
  ledger: Row[];
  historicalDeclarations: Row[];
  openingDeclarations: Row[];
  detailRowLimit: number;
  limitations: string[];
};

const locations = [
  "BR-KHI-01",
  "BR-KHI-02",
  "BR-KHI-03",
  "BR-KHI-04",
  "WH-KHI-01",
  "ONLINE-RS-01",
];

function display(value: unknown): string {
  if (value === null || value === undefined) return "-";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function money(value: unknown): string {
  const number = Number(value ?? 0);

  if (!Number.isFinite(number)) return "-";

  return new Intl.NumberFormat("en-PK", {
    style: "currency",
    currency: "PKR",
    minimumFractionDigits: 2,
  }).format(number);
}

function Table({
  title,
  rows,
  columns,
  empty,
}: {
  title: string;
  rows: Row[];
  columns: Array<[string, string]>;
  empty: string;
}) {
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        <span className="text-xs text-gray-500">
          {rows.length} displayed records
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-gray-500">{empty}</p>
      ) : (
        <div data-wf-u2-tablewrap="true" className="max-h-[600px] overflow-auto">
          <table data-wf-u2-table="true" className="w-full text-left text-sm">
            <thead>
              <tr className="border-b">
                {columns.map(([key, label]) => (
                  <th key={key} className="whitespace-nowrap p-3">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>

            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className="border-b">
                  {columns.map(([key]) => (
                    <td key={key} className="max-w-sm break-words p-3">
                      {display(row[key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Metric({
  label,
  value,
}: {
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-xl border p-4">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="mt-2 text-xl font-semibold">{value}</p>
    </div>
  );
}


function EvidenceWorkflow({
  locationId,
  rows,
  reload,
}: {
  locationId: string;
  rows: Row[];
  reload: () => Promise<void>;
}) {
  const roles = [
    "RETAIL_CASH",
    "RETAIL_CARD_CLEARING",
    "RETAIL_OTHER_CLEARING",
    "RETAIL_SETTLEMENT_BANK",
    "ACCOUNTS_RECEIVABLE",
    "PETTY_CASH",
    "ACCOUNTS_PAYABLE",
    "GOODS_RECEIVED_NOT_INVOICED",
    "CUSTOMER_CREDIT_LIABILITY",
    "RETAIL_REFUND_LIABILITY",
    "LANDED_COST_PAYABLE",
  ];

  const [role, setRole] = useState(roles[0]);
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [type, setType] = useState("CASH_COUNT");
  const [selected, setSelected] = useState("");
  const [decision, setDecision] = useState("REVIEWED");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(review: boolean) {
    setBusy(true);
    setMessage("");

    try {
      const endpoint = review
        ? "/api/v1/expenses/accounting/reconciliation/evidence/" +
          encodeURIComponent(selected) + "/review"
        : "/api/v1/expenses/accounting/reconciliation/evidence";

      const payload = review
        ? {
            decision,
            documentReference: reference,
            note,
          }
        : {
            requestId: crypto.randomUUID(),
            locationId,
            accountRole: role,
            operationalBalance: amount,
            evidenceReference: reference,
            evidenceType: type,
            note,
          };

      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(
          "Evidence operation rejected: " + response.status
        );
      }

      setMessage(
        review
          ? "Independent documentary review recorded."
          : "Reconciliation evidence submitted."
      );

      setReference("");
      setNote("");
      setAmount("");

      await reload();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Evidence operation failed."
      );
    } finally {
      setBusy(false);
    }
  }

  const field = "block w-full rounded border p-2 text-sm";

  return (
    <section className="space-y-4 rounded-xl border p-4">
      <h2 className="font-semibold">
        Reconciliation evidence and independent review
      </h2>

      <p className="text-sm text-gray-600">
        Submit documented operational balances.
        Documentary review does not constitute automatic
        source certification or financial closing authorization.
      </p>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="space-y-1 text-sm">
          Account role
          <select
            className={field}
            value={role}
            onChange={(e) => setRole(e.target.value)}
          >
            {roles.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-sm">
          Operational balance (PKR)
          <input
            className={field}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="Enter documented balance"
          />
        </label>

        <label className="space-y-1 text-sm">
          Evidence type
          <select
            className={field}
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            {[
              "CASH_COUNT",
              "BANK_STATEMENT",
              "SETTLEMENT_STATEMENT",
              "RECEIVABLE_REGISTER",
              "PAYABLE_REGISTER",
              "LIABILITY_REGISTER",
              "DUMMY_RESET_DOCUMENT",
              "OTHER_DOCUMENT",
            ].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-sm">
          Document reference
          <input
            className={field}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            maxLength={200}
          />
        </label>
      </div>

      <label className="block space-y-1 text-sm">
        Evidence explanation or review note
        <textarea
          className={field}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={4}
          maxLength={2000}
        />
      </label>

      <button
        type="button"
        disabled={
          busy ||
          !amount.trim() ||
          reference.trim().length < 3 ||
          note.trim().length < 20
        }
        onClick={() => submit(false)}
        className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50"
      >
        Submit reconciliation evidence
      </button>

      <div className="space-y-3 border-t pt-4">
        <h3 className="font-medium">Independent review</h3>

        <select
          className={field}
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="">Select pending evidence</option>
          {rows
            .filter(
              (r) => r.documentReviewStatus === "PENDING"
            )
            .map((r) => (
              <option
                key={String(r.id)}
                value={String(r.id)}
              >
                {String(r.accountRole)} - {String(r.evidenceReference)}
              </option>
            ))}
        </select>

        <select
          className={field}
          value={decision}
          onChange={(e) => setDecision(e.target.value)}
        >
          <option value="REVIEWED">
            Documentary evidence reviewed
          </option>
          <option value="REJECTED">
            Reject documentary evidence
          </option>
        </select>

        <button
          type="button"
          disabled={
            busy ||
            !selected ||
            reference.trim().length < 3 ||
            note.trim().length < 20
          }
          onClick={() => submit(true)}
          className="rounded border px-4 py-2 disabled:opacity-50"
        >
          Record independent review
        </button>
      </div>

      {message && (
        <p role="status" className="text-sm">{message}</p>
      )}
    </section>
  );
}

export default function FinancialReconciliationPage() {
  const [locationId, setLocationId] = useState("");
  const [result, setResult] = useState<Register | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [scope, setScope] = useState("ALL");

  async function load() {
    setLoading(true);
    setError("");
    setResult(null);

    try {
      const response = await fetch(
        "/api/v1/expenses/accounting/reconciliation/" +
          encodeURIComponent(locationId.trim()),
        {
          credentials: "same-origin",
          cache: "no-store",
        }
      );

      if (!response.ok) {
        throw new Error(
          "Unable to load reconciliation register: " +
            response.status
        );
      }

      const data = await response.json();
      setResult(data);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Request failed"
      );
    } finally {
      setLoading(false);
    }
  }

  const historicalCount = (result?.eventSummary ?? [])
    .filter((r) => r.cutoverScope === "HISTORICAL")
    .reduce((sum, r) => sum + Number(r.count ?? 0), 0);

  const prospectiveCount = (result?.eventSummary ?? [])
    .filter((r) => r.cutoverScope === "PROSPECTIVE")
    .reduce((sum, r) => sum + Number(r.count ?? 0), 0);

  const outstandingProspective = (result?.eventSummary ?? [])
    .filter(
      (r) =>
        r.cutoverScope === "PROSPECTIVE" &&
        r.authoritativelyPosted !== true
    )
    .reduce((sum, r) => sum + Number(r.count ?? 0), 0);

  return (
    <main data-wf-u2-page="admin/financial-reconciliation" className="mx-auto max-w-7xl space-y-6 p-6">
      <header data-wf-u2-heading="true" className="space-y-2">
        <h1 data-wf-u2-title="true" className="text-2xl font-semibold">
          Operational Financial Reconciliation
        </h1>

        <p className="text-sm text-gray-500">
          Opening balance evidence, economic event coverage,
          ledger reconciliation and historical accounting.
        </p>

        <nav data-wf-u2-redundant-nav="true" className="flex flex-wrap gap-4 text-sm">
          <a className="underline" href="/admin/financial-cutover">
            Cutover governance
          </a>

          <a className="underline" href="/admin/financial-statements">
            Financial statements
          </a>

          <a className="underline" href="/admin/accounting-integration">
            Accounting integration
          </a>
        </nav>
      </header>

      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="font-semibold">Location reconciliation</h2>

        <p className="text-xs text-gray-500">
          Configured location codes: {locations.join(", ")}
        </p>

        <label className="block text-sm">
          Authorized location UUID
          <input
            value={locationId}
            onChange={(e) => {
              setLocationId(e.target.value);
              setResult(null);
            }}
            disabled={loading}
            className="mt-1 block w-full rounded border p-2"
            placeholder="Enter location UUID"
          />
        </label>

        <button
          type="button"
          disabled={loading || !locationId.trim()}
          onClick={load}
          className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50"
        >
          {loading ? "Loading reconciliation..." : "Load reconciliation"}
        </button>

        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
      </section>

      {result && (
        <>
          <section className="space-y-2 rounded-xl border p-4">
            <h2 className="text-lg font-semibold">
              {result.location.code} - {result.location.name}
            </h2>

            <p className="text-sm">
              Cutover: {result.cutoverAt}
            </p>

            <p className="text-sm font-medium">
              Operational certification outstanding
            </p>

            {result.limitations.map((item) => (
              <p key={item} className="text-xs text-gray-500">
                {item}
              </p>
            ))}
          </section>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Metric
              label="Opening account roles"
              value={result.coverage.length}
            />

            <Metric
              label="Historical events"
              value={historicalCount}
            />

            <Metric
              label="Prospective events"
              value={prospectiveCount}
            />

            <Metric
              label="Outstanding prospective events"
              value={outstandingProspective}
            />

            <Metric
              label="Unresolved evidence records"
              value={result.unresolvedCount}
            />

            <Metric
              label="Posted journals"
              value={display(result.journals?.journalCount)}
            />

            <Metric
              label="Posted debit"
              value={money(result.journals?.debit)}
            />

            <Metric
              label="Posted credit"
              value={money(result.journals?.credit)}
            />
          </div>

          <Table
            title="Opening balance coverage"
            rows={result.coverage}
            columns={[
              ["accountRole", "Account role"],
              ["evidenceCount", "Evidence records"],
              ["operationalSourceCertified", "Certified"],
              ["status", "Status"],
            ]}
            empty="No opening coverage records."
          />

          <Table
            title="Authoritative ledger balances"
            rows={result.ledger}
            columns={[
              ["accountCode", "Account"],
              ["debit", "Debit"],
              ["credit", "Credit"],
              ["balance", "Net balance"],
            ]}
            empty="No posted ledger balances. This does not certify zero operational activity."
          />

          <Table
            title="Economic event summary"
            rows={result.eventSummary}
            columns={[
              ["cutoverScope", "Scope"],
              ["eventType", "Event type"],
              ["authoritativelyPosted", "Posted"],
              ["verifiedHistoricalMatch", "Historical match"],
              ["count", "Count"],
              ["amount", "Source amount"],
            ]}
            empty="No registered economic events."
          />

          <section className="rounded-xl border p-4">
            <label className="block text-sm">
              Economic event scope
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value)}
                className="ml-3 rounded border p-2"
              >
                <option value="ALL">All events</option>
                <option value="HISTORICAL">Historical</option>
                <option value="PROSPECTIVE">Prospective</option>
              </select>
            </label>
          </section>

          <Table
            title="Economic event details"
            rows={result.events.filter(
              (r) => scope === "ALL" || r.cutoverScope === scope
            )}
            columns={[
              ["cutoverScope", "Scope"],
              ["eventType", "Event"],
              ["reference", "Reference"],
              ["eventAt", "Economic date"],
              ["amount", "Amount"],
              ["evidenceState", "Evidence"],
              ["authoritativelyPosted", "Posted"],
              ["verifiedHistoricalMatch", "Historical match"],
            ]}
            empty="No matching events in the displayed records."
          />

          <Table
            title="Unresolved accounting evidence"
            rows={result.unresolved}
            columns={[
              ["sourceType", "Source type"],
              ["reference", "Reference"],
              ["amount", "Amount"],
              ["eventAt", "Date"],
              ["exception", "Exception"],
            ]}
            empty="No unresolved records returned by the accounting evidence register."
          />


          <EvidenceWorkflow
            locationId={locationId}
            rows={result.evidence}
            reload={load}
          />

          <Table
            title="Operational reconciliation evidence"
            rows={result.evidence}
            columns={[
              ["accountRole", "Account role"],
              ["ledgerBalance", "Ledger balance"],
              ["operationalBalance", "Operational balance"],
              ["difference", "Difference"],
              ["evidenceReference", "Evidence reference"],
              ["documentReviewStatus", "Document review"],
              ["operationalSourceCertified", "Certified"],
            ]}
            empty="No operational reconciliation evidence has been recorded."
          />

          <Table
            title="Opening balance declarations"
            rows={result.openingDeclarations}
            columns={[
              ["accountRole", "Account role"],
              ["accountCode", "Account"],
              ["amount", "Amount"],
              ["documentReference", "Reference"],
              ["status", "Status"],
            ]}
            empty="No opening balance declarations."
          />

          <Table
            title="Historical cutover declarations"
            rows={result.historicalDeclarations}
            columns={[
              ["eventType", "Event"],
              ["sourceId", "Source"],
              ["eventAt", "Economic date"],
              ["documentReference", "Reference"],
              ["status", "Status"],
            ]}
            empty="No historical cutover declarations."
          />

          <p className="text-xs text-gray-500">
            Detailed registers display up to {result.detailRowLimit}
            {" "}records each. Summary counts are calculated separately.
            Economic event amounts must not be interpreted as
            consolidated revenue or profit.
          </p>
        </>
      )}
    </main>
  );
}
