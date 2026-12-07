import type { TicketIssuanceSummary } from '@erp/contracts';
import { Notice, Panel } from '@/shared/ui';

type AirlineCount = TicketIssuanceSummary['airlines'][number];

function IssuanceTable({
  title,
  groupLabel,
  airlines,
  rows,
  total,
}: {
  title: string;
  groupLabel: string;
  airlines: AirlineCount[];
  rows: {
    key: string;
    name: string;
    total: number;
    airlines: AirlineCount[];
  }[];
  total: number;
}) {
  return (
    <Panel title={title}>
      <div className="table-region issuance-table" tabIndex={0} aria-label={title}>
        <table aria-label={title}>
          <thead>
            <tr>
              <th scope="col">{groupLabel}</th>
              {airlines.map(({ code }) => (
                <th scope="col" className="amount" key={code}>
                  {code}
                </th>
              ))}
              <th scope="col" className="amount">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const counts = new Map(row.airlines.map(({ code, count }) => [code, count]));
              return (
                <tr key={row.key}>
                  <th scope="row">{row.name}</th>
                  {airlines.map(({ code }) => (
                    <td className="amount" key={code}>
                      {counts.get(code) ?? 0}
                    </td>
                  ))}
                  <td className="amount">
                    <strong>{row.total}</strong>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              {airlines.map(({ code, count }) => (
                <td className="amount" key={code}>
                  {count}
                </td>
              ))}
              <td className="amount">{total}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Panel>
  );
}

export function TicketIssuanceTables({ data }: { data: TicketIssuanceSummary }) {
  return data.total ? (
    <>
      <IssuanceTable
        title="Tickets by B2B agent and airline"
        groupLabel="B2B agent / customer"
        airlines={data.airlines}
        total={data.total}
        rows={data.agents.map((row) => ({
          ...row,
          key: row.id ?? row.label,
          name: row.label,
        }))}
      />
      <IssuanceTable
        title="Tickets by issuing staff and airline"
        groupLabel="Issuing staff"
        airlines={data.airlines}
        total={data.total}
        rows={data.staff.map((row) => ({
          ...row,
          key: row.label === null ? 'unrecorded' : 'named:' + row.label,
          name: row.label ?? 'Staff not recorded',
        }))}
      />
    </>
  ) : (
    <Notice title="No recorded ticket issuance for this date" />
  );
}
