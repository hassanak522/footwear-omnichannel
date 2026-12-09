"use client";

import { useState } from "react";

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

export default function FinancialReconciliationPage() {
  const [locationId, setLocationId] = useState("");
  const [result, setResult] = useState<unknown>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    setError("");
    setResult(null);

    try {
      const response = await fetch(
        "/api/v1/expenses/accounting/cutover/" +
          encodeURIComponent(locationId.trim()),
        {
          credentials: "same-origin",
          cache: "no-store",
        }
      );

      if (!response.ok) {
        throw new Error(
          "Unable to load cutover register: " +
            response.status
        );
      }

      setResult(await response.json());
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Request failed"
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">
          Operational Financial Reconciliation
        </h1>
        <p className="text-sm text-gray-600">
          Accounting cutover: 9 December 2026,
          07:50:50.450 UTC
        </p>
        <a
          href="/admin/financial-cutover"
          className="text-sm text-blue-600 underline"
        >
          Return to financial cutover governance
        </a>
      </header>

      <section className="rounded-lg border p-4">
        <h2 className="font-semibold">
          Reconciliation status
        </h2>
        <p className="mt-2 text-sm">
          Operational balances are not yet certified.
          Historical transactions remain preserved.
          Financial period closure is not authorized
          by this workspace.
        </p>
      </section>

      <section className="rounded-lg border p-4">
        <h2 className="mb-4 font-semibold">
          Required opening balance evidence
        </h2>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b">
                <th className="p-3">Account role</th>
                <th className="p-3">Required evidence</th>
                <th className="p-3">Certification</th>
              </tr>
            </thead>
            <tbody>
              {roles.map((role) => (
                <tr key={role} className="border-b">
                  <td className="p-3">
                    {role.replace(/_/g, " ")}
                  </td>
                  <td className="p-3">
                    Operational balance and ledger reconciliation
                  </td>
                  <td className="p-3">
                    Required
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-semibold">
          Existing location cutover register
        </h2>

        <label className="block text-sm">
          Location UUID
          <input
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
            className="mt-1 block w-full rounded border p-2"
            placeholder="Enter authorized location UUID"
          />
        </label>

        <button
          type="button"
          disabled={loading || !locationId.trim()}
          onClick={load}
          className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50"
        >
          {loading ? "Loading..." : "Load cutover register"}
        </button>

        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}

        {result !== null && (
          <pre className="max-h-[600px] overflow-auto rounded border p-4 text-xs">
            {JSON.stringify(result, null, 2)}
          </pre>
        )}
      </section>
    </main>
  );
}