import Link from "next/link";
import { ownCategoryWords, whatFor } from "@/lib/partnerInvoices";
import { optionsFor } from "@/lib/choices";
import { getTranslator, type MessageKey } from "@/i18n";
import { formatAmount, toCents } from "@/lib/money";
import {
  expenseStatusTone,
  expensesByCategory,
  listExpenses,
} from "@/lib/expenses";
import { Card, Empty, PageHeader, Pill, Stat } from "@/components/ui";
import { ourCompanies, partyOptions } from "@/lib/parties";
import SearchBox from "@/components/SearchBox";
import RowLink from "@/components/RowLink";
import Pagination, { paginate } from "@/components/Pagination";
import Pick from "@/components/Pick";
import { many } from "@/lib/filters";
import Disclosure from "@/components/Disclosure";
import SubmitButton from "@/components/SubmitButton";
import { PAPERS } from "@/lib/papers";
import { papersByCategory } from "@/lib/papersDefaults";
import { savePapersDefaults } from "./actions";

const PER_PAGE = 20;

const day = (value: Date | null | undefined) =>
  value ? new Date(value).toISOString().slice(0, 10) : "";

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; category?: string; status?: string; direction?: string; company?: string; party?: string; page?: string }>;
}) {
  const params = await searchParams;
  const { locale, t } = await getTranslator();
  const query = (params.q ?? "").trim();
  const category = params.category ?? "";
  const status = params.status ?? "";
  const direction = params.direction ?? "";
  const company = params.company ?? "";
  const party = params.party ?? "";
  const { page, perPage, offset } = paginate(params, PER_PAGE);

  const [{ rows, total, income, costs }, byCategory, companies, everybody] = await Promise.all([
    listExpenses({ query, category, status, direction, company, party, limit: perPage, offset }),
    expensesByCategory(),
    ourCompanies(),
    party ? partyOptions() : Promise.resolve([]),
  ]);
  /* Opened from somebody's page: whose invoices these are. */
  const partyShown = party ? (everybody.find((one) => one.value === party)?.name ?? "") : "";
  const ourName = new Map(companies.map((one) => [one.id, one.name]));
  const papersDefaults = await papersByCategory();
  const oneEleven = companies[0]?.name ?? "One Eleven";
  const money = (cents: number) => formatAmount(cents, locale);

  const today = new Date();
  /* The categories as the office has them in the Builder. */
  const ownWords = await ownCategoryWords();
  const everyCategory = await optionsFor("expenseCategory", t, { everything: true });

  return (
    <>
      <PageHeader
        title={t("invoices.title")}
        subtitle={t("invoices.subtitle")}
        action={
          <Link href="/invoices/new" target="_blank" rel="noreferrer" className="btn btn-primary">
            {t("invoices.new")}
          </Link>
        }
      />

      {/* Money coming in and money going out, side by side, never added together. */}
      <div className="tinted mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-invoice-totals>
        {/* Income in green, expenses in red, so the two sides are never read as one. */}
        <Stat tone="good" label={t("invoices.incomeBilled")} value={money(income.billedCents)} hint={`${money(income.paidCents)} ${t("invoices.received").toLowerCase()}`} />
        <Stat tone="good" label={t("invoices.toReceive")} value={money(income.owedCents)} />
        <Stat tone="bad" label={t("invoices.costsBilled")} value={money(costs.billedCents)} hint={`${money(costs.paidCents)} ${t("invoices.paid").toLowerCase()}`} />
        <Stat tone="bad" label={t("invoices.toPay")} value={money(costs.owedCents)} />
      </div>

      <div className="space-y-4">
        <Card title={t("invoices.byCategory")}>
          {byCategory.length === 0 ? (
            <Empty message={t("common.none")} />
          ) : (
            <div className="overflow-x-auto">
              <table className="data">
                <thead>
                  <tr>
                    <th>{t("invoices.category")}</th>
                    <th className="ctr">{t("invoices.count")}</th>
                    <th className="ctr">{t("invoices.income")}</th>
                    <th className="ctr">{t("invoices.toReceive")}</th>
                    <th className="ctr">{t("invoices.expenses")}</th>
                    <th className="ctr">{t("invoices.toPay")}</th>
                  </tr>
                </thead>
                <tbody>
                  {byCategory.map((row) => (
                    <tr key={row.category}>
                      <td>
                        <Link href={`/invoices?category=${row.category}`} className="hover:underline">
                          {t(`invoices.category.${row.category}` as MessageKey)}
                        </Link>
                      </td>
                      <td className="ctr">{row.count}</td>
                      <td className="ctr">{row.incomeCents ? money(row.incomeCents) : ""}</td>
                      <td className="ctr">{row.incomeOwedCents ? money(row.incomeOwedCents) : ""}</td>
                      <td className="ctr">{row.costCents ? money(row.costCents) : ""}</td>
                      <td className="ctr">{row.costOwedCents ? money(row.costOwedCents) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card>
          {/* The key makes the filters show the address when a link opens this page with other filters. */}
          <SearchBox
            key={`${query}|${category}|${company}|${direction}|${status}|${party}`}
            action="/invoices"
            query={query}
            placeholder={t("invoices.searchPlaceholder")}
            searchLabel={t("common.search")}
            clearLabel={t("common.clear")}
            filtered={Boolean(query || category || status || direction || company || party)}
            resetLabel={t("list.resetAll")}
          >
            <Pick
              name="category"
              label={t("invoices.category")}
              chosen={many(category)}
              anything={t("common.all")}
              choices={everyCategory}
            />
            <Pick
              name="company"
              label={t("invoices.companyFilter")}
              chosen={many(company)}
              anything={t("common.all")}
              choices={companies.map((one) => ({ value: one.id || "ours", label: one.name }))}
            />
            <Pick
              name="direction"
              label={t("invoices.which")}
              chosen={many(direction)}
              anything={t("common.all")}
              choices={[
                { value: "OUT", label: t("invoices.direction.OUT") },
                { value: "IN", label: t("invoices.direction.IN") },
              ]}
            />
            <Pick
              name="status"
              label={t("common.status")}
              chosen={many(status)}
              anything={t("common.all")}
              choices={[
                { value: "OVERDUE", label: t("invoices.status.OVERDUE") },
                { value: "UNPAID", label: t("invoices.status.UNPAID") },
                { value: "PARTIALLY_PAID", label: t("invoices.status.PARTIALLY_PAID") },
                { value: "PAID", label: t("invoices.status.PAID") },
                { value: "RECEIPT_MISSING", label: t("invoices.status.RECEIPT_MISSING") },
              ]}
            />
            {party ? <input type="hidden" name="party" value={party} /> : null}
          </SearchBox>

          {party ? (
            <p className="mt-3 flex flex-wrap items-center gap-2 text-sm" data-party-filter>
              <Pill tone="teal">
                {t("invoices.onlyOf")} {partyShown || t("invoices.partyOTHER")}
              </Pill>
              <Link href="/invoices" className="text-xs text-brand-teal-dark hover:underline">
                {t("invoices.showAll")}
              </Link>
            </p>
          ) : null}

          <p className="mt-3 text-xs text-brand-graphite/60">{t("invoices.rowHint")}</p>
          <div className="mt-2 overflow-x-auto">
            {rows.length === 0 ? (
              <Empty
                message={
                  query || category || status || direction || company || party ? t("invoices.noneFound") : t("invoices.noneYet")
                }
              />
            ) : (
              <table className="data">
                <thead>
                  <tr>
                    <th>{t("invoices.from")}</th>
                    <th>{t("invoices.to")}</th>
                    <th>{t("invoices.category")}</th>
                    <th>{t("invoices.number")}</th>
                    <th className="ctr">{t("invoices.issued")}</th>
                    <th className="ctr">{t("invoices.due")}</th>
                    <th className="ctr">{t("contracts.amount")}</th>
                    <th className="ctr">{t("invoices.paidOrReceived")}</th>
                    <th>{t("common.status")}</th>
                    <th>{t("projects.title")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const out = r.expense.direction === "OUT";
                    const overdue = r.expense.status !== "PAID" && r.expense.dueDate !== null && new Date(r.expense.dueDate) < today;
                    const ours = ourName.get(r.expense.ourCompanyId ?? "") ?? oneEleven;
                    const them = (
                      <Link href={`/invoices/${r.expense.id}`} target="_blank" rel="noreferrer" className="font-semibold hover:underline">
                        {r.expense.supplier}
                      </Link>
                    );
                    return (
                      <RowLink key={r.expense.id} href={`/invoices/${r.expense.id}`} data-invoice-row={r.expense.direction}>
                        <td>
                          {out ? <span className="text-xs">{ours}</span> : them}
                          {!out && r.expense.description ? <div className="text-xs text-brand-graphite/60">{r.expense.description}</div> : null}
                        </td>
                        <td>
                          {out ? them : <span className="text-xs">{ours}</span>}
                          {out && r.expense.description ? <div className="text-xs text-brand-graphite/60">{r.expense.description}</div> : null}
                        </td>
                        <td className="text-xs">
                          <Pill tone={out ? "teal" : "neutral"}>{t(`invoices.direction.${out ? "OUT" : "IN"}` as MessageKey)}</Pill>
                          <div className="mt-0.5">{whatFor(r.expense, ownWords)}</div>
                        </td>
                        <td className="text-xs">{r.expense.reference ?? ""}</td>
                        <td className="ctr text-xs">{day(r.expense.issueDate)}</td>
                        <td className="ctr text-xs">
                          {day(r.expense.dueDate)}
                          {overdue ? <div className="text-[color:var(--color-negative)]">{t("invoices.overdue")}</div> : null}
                        </td>
                        <td className="ctr font-semibold">{money(toCents(r.expense.totalAmount))}</td>
                        <td className="ctr">{money(toCents(r.expense.paidAmount))}</td>
                        <td>
                          <Pill tone={r.receiptMissing ? "warn" : (expenseStatusTone(r.expense.status) as "good" | "warn" | "neutral")}>
                            {r.receiptMissing ? t("invoices.status.RECEIPT_MISSING") : t(`invoices.status.${r.expense.status}` as MessageKey)}
                          </Pill>
                        </td>
                        <td className="text-xs">
                          {r.developments ? (
                            <span data-developments>{r.developments}</span>
                          ) : r.project ? (
                            <Link href={`/projects/${r.project.id}`} target="_blank" rel="noreferrer" className="hover:underline">
                              {r.project.name}
                            </Link>
                          ) : (
                            ""
                          )}
                        </td>
                        <td className="ctr">
                          <Link href={`/invoices/${r.expense.id}`} target="_blank" rel="noreferrer" className="btn btn-secondary !px-3 !py-1 !text-xs" data-open-invoice>
                            {t("invoices.open")}
                          </Link>
                        </td>
                      </RowLink>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <Pagination
            basePath="/invoices"
            params={params}
            info={{ page, perPage, total }}
            labels={{
              previous: t("common.previous"),
              next: t("common.next"),
              showing: t("common.showing"),
              of: t("common.of"),
            }}
          />
        </Card>

        {/* What a new invoice received starts with, for each category: only those papers are ever asked for. */}
        <Card title={t("invoices.papersDefaultsTitle")}>
          <Disclosure showLabel={t("common.edit")} hideLabel={t("common.cancel")} tone="secondary">
            <form action={savePapersDefaults} className="space-y-2" data-papers-defaults>
              <p className="text-xs text-brand-graphite/60">{t("invoices.papersDefaultsHint")}</p>
              <ul className="divide-y divide-brand-line rounded border border-brand-line text-sm">
                {(await optionsFor("expenseCategory", t)).map((one) => (
                  <li key={one.value} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                    <span>{one.label}</span>
                    <select name={`papers_${one.value}`} defaultValue={papersDefaults[one.value] ?? "BOTH"} className="select !w-auto !py-1 !text-xs">
                      {PAPERS.map((choice) => (
                        <option key={choice} value={choice}>
                          {t(`invoices.papers.${choice}` as MessageKey)}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
              <SubmitButton className="btn btn-secondary">{t("common.save")}</SubmitButton>
            </form>
          </Disclosure>
        </Card>
      </div>
    </>
  );
}
