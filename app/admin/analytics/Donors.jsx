'use client';

// Repeat donors: how many of the same people gave to more than one campaign, which campaigns share donors,
// and the share of Punjabi donors. Counts use a donor code from the server (no names needed), so everyone
// with Analytics sees the numbers; only full admins also see who the donors are.
import { useMemo, useState } from 'react';
import { Stats, inr } from '../_ui/shared';
import { COMPARE_BY, dayOf, longDay } from './analytics-data';
import { downloadXlsx } from '@/lib/xlsx-lite';

const byCampaign = COMPARE_BY[0];
const pct = (part, whole) => {
  if (!whole) return '—';
  const p = Math.round((part / whole) * 100);
  return p === 0 && part > 0 ? '<1%' : `${p}%`;
};
const num = (n) => n.toLocaleString('en-IN');
const LIST_ON_SCREEN = 200;

export default function Donors({ donations, start, end, periodText, sourceText, showAmount, showNames }) {
  // These dates, or every donation there is (repeat giving shows best over a long time).
  const [scope, setScope] = useState('all');

  const data = useMemo(() => {
    const people = new Map();
    const camps = new Map();
    donations.forEach((d) => {
      if (!d.who) return;
      const day = dayOf(d.createdAt);
      if (!day || (scope === 'dates' && (day < start || day > end))) return;
      const key = byCampaign.key(d);
      const amount = Number(d.grandTotal) || 0;
      const c = camps.get(key) || { key, name: byCampaign.name(d, key), who: new Map() };
      c.who.set(d.who, (c.who.get(d.who) || 0) + 1);
      camps.set(key, c);
      const p = people.get(d.who) || { who: d.who, punjabi: false, n: 0, amount: 0, camps: new Map(), last: '', name: '', contact: '' };
      p.n += 1;
      p.amount += amount;
      p.punjabi = p.punjabi || d.punjabi === true;
      p.camps.set(key, (p.camps.get(key) || 0) + 1);
      if (day >= p.last) {
        p.last = day;
        p.name = String(d.donor?.name || p.name || '').trim();
        p.contact = d.donor?.email || d.donor?.phone || p.contact;
      }
      people.set(d.who, p);
    });

    const list = [...people.values()];
    const multi = list.filter((p) => p.camps.size > 1);
    const nameOf = Object.fromEntries([...camps.values()].map((c) => [c.key, c.name]));

    const campaigns = [...camps.values()].map((c) => {
      const ids = [...c.who.keys()];
      const ps = ids.map((id) => people.get(id));
      return {
        key: c.key,
        name: c.name,
        donors: ids.length,
        punjabi: ps.filter((p) => p.punjabi).length,
        alsoOther: ps.filter((p) => p.camps.size > 1).length,
        again: [...c.who.values()].filter((n) => n > 1).length,
      };
    }).sort((a, b) => b.donors - a.donors);
    const sizeOf = Object.fromEntries(campaigns.map((c) => [c.key, c.donors]));

    const pairMap = new Map();
    multi.forEach((p) => {
      const keys = [...p.camps.keys()].sort();
      for (let i = 0; i < keys.length; i += 1) {
        for (let j = i + 1; j < keys.length; j += 1) {
          const id = `${keys[i]}|${keys[j]}`;
          pairMap.set(id, (pairMap.get(id) || 0) + 1);
        }
      }
    });
    const pairs = [...pairMap].map(([id, n]) => {
      const [a, b] = id.split('|');
      return { a: nameOf[a], b: nameOf[b], n, ofSmaller: n / Math.max(1, Math.min(sizeOf[a], sizeOf[b])) };
    }).sort((x, y) => y.n - x.n);

    const spread = [2, 3, 4].map((k) => ({
      label: k === 4 ? '4 or more campaigns' : `${k} campaigns`,
      n: multi.filter((p) => (k === 4 ? p.camps.size >= 4 : p.camps.size === k)).length,
    }));

    const people2 = multi
      .map((p) => ({ ...p, campNames: [...p.camps].sort((a, b) => b[1] - a[1]).map(([k, n]) => (n > 1 ? `${nameOf[k]} (${n})` : nameOf[k])) }))
      .sort((a, b) => b.camps.size - a.camps.size || b.amount - a.amount);

    return {
      donors: list.length,
      punjabi: list.filter((p) => p.punjabi).length,
      multi: multi.length,
      multiPunjabi: multi.filter((p) => p.punjabi).length,
      again: list.filter((p) => p.n > 1).length,
      multiAmount: multi.reduce((s, p) => s + p.amount, 0),
      allAmount: list.reduce((s, p) => s + p.amount, 0),
      campaigns,
      pairs,
      spread,
      people: people2,
    };
  }, [donations, scope, start, end]);

  const scopeText = scope === 'all' ? 'All time' : periodText;

  const download = () => {
    const head = (cells) => cells.map((v) => ({ v, s: 'head' }));
    const sheets = [
      {
        name: 'Summary',
        widths: [40, 16, 14],
        rows: [
          head(['Repeat donors', '', '']),
          ['Period', scopeText, ''],
          ['Traffic', sourceText, ''],
          [],
          head(['', 'Donors', 'Share']),
          ['Donors', data.donors, ''],
          ['Gave to 2 or more campaigns', data.multi, { v: data.donors ? data.multi / data.donors : 0, s: 'pct' }],
          ...data.spread.map((s) => [`  ${s.label}`, s.n, { v: data.donors ? s.n / data.donors : 0, s: 'pct' }]),
          ['Gave more than once (any campaign)', data.again, { v: data.donors ? data.again / data.donors : 0, s: 'pct' }],
          ['Punjabi donors (by name, estimate)', data.punjabi, { v: data.donors ? data.punjabi / data.donors : 0, s: 'pct' }],
          ['Punjabi among donors to 2+ campaigns', data.multiPunjabi, { v: data.multi ? data.multiPunjabi / data.multi : 0, s: 'pct' }],
          ...(showAmount ? [['Given by donors to 2+ campaigns', { v: data.multiAmount, s: 'inr' }, { v: data.allAmount ? data.multiAmount / data.allAmount : 0, s: 'pct' }]] : []),
        ],
      },
      {
        name: 'Campaigns',
        widths: [36, 10, 12, 12, 16, 16, 14],
        rows: [
          head(['Campaign', 'Donors', 'Punjabi', 'Punjabi %', 'Also gave to others', 'Also gave %', 'Gave again here']),
          ...data.campaigns.map((c) => [c.name, c.donors, c.punjabi, { v: c.donors ? c.punjabi / c.donors : 0, s: 'pct' },
            c.alsoOther, { v: c.donors ? c.alsoOther / c.donors : 0, s: 'pct' }, c.again]),
        ],
      },
      {
        name: 'Shared donors',
        widths: [36, 36, 14, 20],
        rows: [
          head(['Campaign', 'And campaign', 'Same donors', '% of smaller campaign']),
          ...data.pairs.map((p) => [p.a, p.b, p.n, { v: p.ofSmaller, s: 'pct' }]),
        ],
      },
      ...(showNames ? [{
        name: 'Donors in 2+ campaigns',
        widths: [28, 32, 60, 12, ...(showAmount ? [14] : []), 16],
        rows: [
          head(['Name', 'Email / phone', 'Campaigns', 'Donations', ...(showAmount ? ['Amount'] : []), 'Last donation']),
          ...data.people.map((p) => [p.name, p.contact, p.campNames.join(', '), p.n, ...(showAmount ? [{ v: p.amount, s: 'inr' }] : []), p.last]),
        ],
      }] : []),
    ];
    downloadXlsx(`sikhaid-repeat-donors-${scope === 'all' ? 'all-time' : `${start}-to-${end}`}.xlsx`, sheets);
  };

  return (
    <>
      <section className="adm-panel adm-panel-pad">
        <div className="adm-an-report-head">
          <div>
            <h2 className="adm-an-title">Repeat donors · {scopeText}</h2>
            <p className="adm-sub">The same person is matched by their email (or phone) · {sourceText}</p>
          </div>
          <div className="adm-an-row">
            <div className="adm-quick-days" role="group" aria-label="Period">
              <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>All time</button>
              <button type="button" aria-pressed={scope === 'dates'} onClick={() => setScope('dates')}>{periodText}</button>
            </div>
            <button type="button" className="adm-btn adm-btn-primary" onClick={download} disabled={!data.donors}>Download Excel</button>
          </div>
        </div>
      </section>

      <Stats
        items={[
          { label: 'Donors', value: num(data.donors), hint: scopeText, icon: 'heart' },
          { label: 'Gave to 2+ campaigns', value: num(data.multi), hint: `${pct(data.multi, data.donors)} of donors`, icon: 'support' },
          { label: 'Gave more than once', value: num(data.again), hint: `${pct(data.again, data.donors)} of donors · any campaign`, icon: 'calendar' },
          { label: 'Punjabi donors', value: pct(data.punjabi, data.donors), hint: `${num(data.punjabi)} of ${num(data.donors)} · estimate by name`, icon: 'heart' },
        ]}
      />

      <section className="adm-panel adm-panel-pad">
        <h2 className="adm-an-title">Same donors in more than one campaign</h2>
        <p className="adm-sub adm-an-note">
          {num(data.multi)} donors gave to more than one campaign
          {data.multi > 0 && <> · {pct(data.multiPunjabi, data.multi)} of them Punjabi</>}
          {showAmount && data.multi > 0 && <> · they gave {inr(data.multiAmount)} ({pct(data.multiAmount, data.allAmount)} of the total)</>}
        </p>
        <div className="adm-table-wrap">
          <table className="adm-table adm-an-report">
            <thead><tr><th>Gave to</th><th>Donors</th><th>Share of donors</th></tr></thead>
            <tbody>
              {data.spread.map((s) => <tr key={s.label}><td>{s.label}</td><td>{num(s.n)}</td><td>{pct(s.n, data.donors)}</td></tr>)}
            </tbody>
          </table>
        </div>
      </section>

      <section className="adm-panel adm-panel-pad">
        <h2 className="adm-an-title">Which campaigns share donors</h2>
        <p className="adm-sub adm-an-note">People who gave to both campaigns. &quot;% of smaller&quot; is out of the donors of the smaller of the two.</p>
        <div className="adm-table-wrap">
          <table className="adm-table adm-an-report">
            <thead><tr><th>Campaign</th><th>And campaign</th><th>Same donors</th><th>% of smaller</th></tr></thead>
            <tbody>
              {data.pairs.length === 0 && <tr><td colSpan={4}>No donor gave to two campaigns in this period.</td></tr>}
              {data.pairs.slice(0, 30).map((p) => (
                <tr key={`${p.a}|${p.b}`}><td>{p.a}</td><td>{p.b}</td><td><b>{num(p.n)}</b></td><td>{Math.round(p.ofSmaller * 100)}%</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="adm-panel adm-panel-pad">
        <h2 className="adm-an-title">Each campaign: repeat and Punjabi donors</h2>
        <p className="adm-sub adm-an-note">Punjabi is an estimate from donor names (Singh, Kaur and common Punjabi surnames); the website asks for no address or state.</p>
        <div className="adm-table-wrap">
          <table className="adm-table adm-an-report">
            <thead>
              <tr><th>Campaign</th><th>Donors</th><th>Punjabi donors</th><th>Also gave to other campaigns</th><th>Gave again to this one</th></tr>
            </thead>
            <tbody>
              {data.campaigns.map((c) => (
                <tr key={c.key}>
                  <td>{c.name}</td>
                  <td>{num(c.donors)}</td>
                  <td>{num(c.punjabi)} <small className="adm-sub">· {pct(c.punjabi, c.donors)}</small></td>
                  <td>{num(c.alsoOther)} <small className="adm-sub">· {pct(c.alsoOther, c.donors)}</small></td>
                  <td>{num(c.again)}</td>
                </tr>
              ))}
              {data.campaigns.length > 0 && (
                <tr className="adm-an-total">
                  <td>All campaigns (each donor once)</td>
                  <td>{num(data.donors)}</td>
                  <td>{num(data.punjabi)} <small className="adm-sub">· {pct(data.punjabi, data.donors)}</small></td>
                  <td>{num(data.multi)} <small className="adm-sub">· {pct(data.multi, data.donors)}</small></td>
                  <td>{num(data.again)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {showNames && (
        <section className="adm-panel adm-panel-pad">
          <h2 className="adm-an-title">Donors who gave to more than one campaign</h2>
          <p className="adm-sub adm-an-note">
            Only full admins see this list.
            {data.people.length > LIST_ON_SCREEN && ` The first ${LIST_ON_SCREEN} of ${num(data.people.length)} are shown; the Excel file has them all.`}
          </p>
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr><th>Donor</th><th>Campaigns</th><th>Donations</th>{showAmount && <th>Amount</th>}<th>Last donation</th></tr>
              </thead>
              <tbody>
                {data.people.slice(0, LIST_ON_SCREEN).map((p) => (
                  <tr key={p.who}>
                    <td><b>{p.name || '—'}</b>{p.contact && <><br /><small className="adm-sub">{p.contact}</small></>}</td>
                    <td>{p.campNames.join(', ')}</td>
                    <td>{p.n}</td>
                    {showAmount && <td>{inr(p.amount)}</td>}
                    <td className="adm-an-nowrap">{p.last ? longDay(p.last) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
