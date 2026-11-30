'use client';

// Full report: every campaign, ad campaign, ad, ad type and source for the chosen dates, each compared with
// the period just before. Day-by-day, weekday and donation-size tables, and the whole thing as an Excel file.
import { useMemo, useState } from 'react';
import { Stats, inr } from '../_ui/shared';
import { addDays, dayOf, dimOf, longDay, shortDay } from './analytics-data';
import { downloadXlsx } from '@/lib/xlsx-lite';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const weekdayOf = (day) => (new Date(`${day}T12:00:00`).getDay() + 6) % 7; // Monday = 0
const SIZES = [
  ['Under ₹500', 0, 500], ['₹500 – 999', 500, 1000], ['₹1,000 – 2,499', 1000, 2500],
  ['₹2,500 – 4,999', 2500, 5000], ['₹5,000 and more', 5000, Infinity],
];
const sizeOf = (amount) => SIZES.findIndex(([, lo, hi]) => amount >= lo && amount < hi);
// How many columns the day-by-day, weekday and size tables show on screen (the Excel file has them all).
const TOP_ON_SCREEN = 6;

const pctChange = (now, before) => (before > 0 ? (now - before) / before : null);
const changeText = (now, before) => {
  const c = pctChange(now, before);
  if (c === null) return now > 0 ? 'New' : '—';
  return `${c >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(c * 100))}%`;
};
const changeTone = (now, before) => {
  const c = pctChange(now, before);
  if (c === null) return '';
  return c > 0.005 ? 'adm-an-up' : c < -0.005 ? 'adm-an-down' : '';
};

// Totals per item of one kind (campaign, ad…), for the dates and the period before them.
function group(donations, dimId, days, prevStart, prevEnd) {
  const dim = dimOf(dimId);
  const camp = dimOf('campaign');
  const first = days[0];
  const last = days[days.length - 1];
  const map = new Map();
  const get = (d) => {
    const key = dim.key(d);
    if (!map.has(key)) {
      map.set(key, { key, names: new Map(), causes: new Map(), n: 0, amount: 0, prevN: 0, prevAmount: 0,
        byDay: {}, weekday: WEEKDAYS.map(() => ({ n: 0, amount: 0 })), sizes: SIZES.map(() => 0), firstDay: '', lastDay: '' });
    }
    return map.get(key);
  };
  donations.forEach((d) => {
    const day = dayOf(d.createdAt);
    if (!day) return;
    const amount = Number(d.grandTotal) || 0;
    if (day >= prevStart && day <= prevEnd) {
      const g = get(d);
      g.prevN += 1;
      g.prevAmount += amount;
      return;
    }
    if (day < first || day > last) return;
    const g = get(d);
    g.n += 1;
    g.amount += amount;
    const slot = g.byDay[day] || (g.byDay[day] = { n: 0, amount: 0 });
    slot.n += 1;
    slot.amount += amount;
    g.weekday[weekdayOf(day)].n += 1;
    g.weekday[weekdayOf(day)].amount += amount;
    const size = sizeOf(amount);
    if (size >= 0) g.sizes[size] += 1;
    if (!g.firstDay || day < g.firstDay) g.firstDay = day;
    if (!g.lastDay || day > g.lastDay) g.lastDay = day;
    const name = dim.name(d, g.key);
    g.names.set(name, (g.names.get(name) || 0) + 1);
    const cause = camp.name(d, camp.key(d));
    g.causes.set(cause, (g.causes.get(cause) || 0) + 1);
  });
  const top = (m) => [...m].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  return [...map.values()]
    .filter((g) => g.n > 0 || g.prevN > 0)
    .map((g) => {
      const best = Object.entries(g.byDay).sort((a, b) => b[1].amount - a[1].amount || b[1].n - a[1].n)[0];
      return {
        ...g,
        name: top(g.names) || (g.key === '__none' ? 'No ad (organic / direct)' : g.key),
        cause: top(g.causes),
        activeDays: Object.keys(g.byDay).length,
        avg: g.n ? g.amount / g.n : 0,
        bestDay: best ? { day: best[0], ...best[1] } : null,
      };
    });
}

export default function Report({ donations, days, dims, showAmount, periodText, sourceText }) {
  const [dimId, setDimId] = useState(dims[0].id);
  const [sort, setSort] = useState({ col: showAmount ? 'amount' : 'n', desc: true });
  const prevEnd = addDays(days[0], -1);
  const prevStart = addDays(days[0], -days.length);
  const prevText = prevStart === prevEnd ? longDay(prevStart) : `${longDay(prevStart)} – ${longDay(prevEnd)}`;

  const all = useMemo(() => Object.fromEntries(dims.map((d) => [d.id, group(donations, d.id, days, prevStart, prevEnd)])),
    [donations, days, dims, prevStart, prevEnd]);
  const rows = all[dimId] || [];
  const total = rows.reduce((t, r) => ({ n: t.n + r.n, amount: t.amount + r.amount, prevN: t.prevN + r.prevN, prevAmount: t.prevAmount + r.prevAmount }),
    { n: 0, amount: 0, prevN: 0, prevAmount: 0 });

  const COLS = [
    { id: 'name', label: dimOf(dimId).label, get: (r) => r.name, text: true },
    ...(dimId !== 'campaign' ? [{ id: 'cause', label: 'Main campaign', get: (r) => r.cause, text: true }] : []),
    { id: 'n', label: 'Donations', get: (r) => r.n },
    ...(showAmount ? [
      { id: 'amount', label: 'Amount', get: (r) => r.amount, inr: true },
      { id: 'avg', label: 'Avg donation', get: (r) => r.avg, inr: true },
      { id: 'perDay', label: 'Amount / day', get: (r) => r.amount / days.length, inr: true },
      { id: 'share', label: 'Share', get: (r) => (total.amount ? r.amount / total.amount : 0), pct: true },
    ] : [
      { id: 'perDay', label: 'Donations / day', get: (r) => r.n / days.length, dec: true },
      { id: 'share', label: 'Share', get: (r) => (total.n ? r.n / total.n : 0), pct: true },
    ]),
    { id: 'activeDays', label: 'Days with donations', get: (r) => r.activeDays },
    { id: 'best', label: 'Best day', get: (r) => (r.bestDay ? r.bestDay.day : ''), text: true },
    { id: 'prev', label: 'Previous period', get: (r) => (showAmount ? r.prevAmount : r.prevN), inr: showAmount },
    { id: 'change', label: 'Change', get: (r) => pctChange(showAmount ? r.amount : r.n, showAmount ? r.prevAmount : r.prevN) ?? -Infinity },
  ];
  const sortCol = COLS.find((c) => c.id === sort.col) || COLS[2];
  const sorted = [...rows].sort((a, b) => {
    const x = sortCol.get(a);
    const y = sortCol.get(b);
    const cmp = sortCol.text ? String(x).localeCompare(String(y)) : x - y;
    return sort.desc ? -cmp : cmp;
  });
  const topRows = [...rows].sort((a, b) => (showAmount ? b.amount - a.amount : b.n - a.n)).filter((r) => r.n > 0);
  const onScreen = topRows.slice(0, TOP_ON_SCREEN);
  const val = (slot) => (showAmount ? slot.amount : slot.n);
  const fmt = (v) => (showAmount ? inr(v) : Math.round(v).toLocaleString('en-IN'));
  // How many of each weekday are in the dates, for averages per weekday.
  const weekdayCount = WEEKDAYS.map((_, i) => days.filter((d) => weekdayOf(d) === i).length);

  const cell = (c, r) => {
    const v = c.get(r);
    if (c.id === 'best') return r.bestDay ? `${shortDay(r.bestDay.day)} · ${fmt(val(r.bestDay))}` : '—';
    if (c.id === 'change') {
      const now = showAmount ? r.amount : r.n;
      const before = showAmount ? r.prevAmount : r.prevN;
      return <span className={changeTone(now, before)}>{changeText(now, before)}</span>;
    }
    if (c.id === 'prev') return v ? (showAmount ? inr(v) : v.toLocaleString('en-IN')) : '—';
    if (c.inr) return inr(v);
    if (c.pct) return `${Math.round(v * 100)}%`;
    if (c.dec) return v.toLocaleString('en-IN', { maximumFractionDigits: 1 });
    if (c.text) return v || '—';
    return Number(v).toLocaleString('en-IN');
  };

  const download = () => {
    const H = (v) => ({ v, s: 'head' });
    const money = (v) => (showAmount ? { v: Math.round(v), s: 'inr' } : v);
    const sheets = [];
    const sum = (key) => all[dims[0].id].reduce((s, r) => s + r[key], 0);
    const tot = { n: sum('n'), amount: sum('amount'), prevN: sum('prevN'), prevAmount: sum('prevAmount') };
    const ch = (now, before) => { const c = pctChange(now, before); return c === null ? '—' : { v: c, s: 'pct' }; };
    sheets.push({
      name: 'Summary',
      widths: [26, 22, 22, 14],
      rows: [
        [H('SikhAid donations report'), H(''), H(''), H('')],
        ['Dates', `${longDay(days[0])} – ${longDay(days[days.length - 1])}`],
        ['Compared with', prevText],
        ['Traffic', sourceText],
        ['Made on', new Date().toLocaleString('en-IN')],
        ['Left out', 'Test payments and monthly sign-ups not yet paid'],
        [],
        [{ v: '', s: 'bold' }, { v: 'These dates', s: 'bold' }, { v: 'Previous period', s: 'bold' }, { v: 'Change', s: 'bold' }],
        ['Donations', tot.n, tot.prevN, ch(tot.n, tot.prevN)],
        ...(showAmount ? [
          ['Amount', money(tot.amount), money(tot.prevAmount), ch(tot.amount, tot.prevAmount)],
          ['Average donation', money(tot.n ? tot.amount / tot.n : 0), money(tot.prevN ? tot.prevAmount / tot.prevN : 0),
            ch(tot.n ? tot.amount / tot.n : 0, tot.prevN ? tot.prevAmount / tot.prevN : 0)],
          ['Amount per day', money(tot.amount / days.length), money(tot.prevAmount / days.length), ch(tot.amount, tot.prevAmount)],
        ] : []),
        ['Donations per day', { v: tot.n / days.length, s: 'dec' }, { v: tot.prevN / days.length, s: 'dec' }, ch(tot.n, tot.prevN)],
        [],
        [{ v: 'Sheets in this file', s: 'bold' }],
        ...dims.map((d) => [`${d.label}s`, `Every ${d.label.toLowerCase()} with totals, averages and change`]),
        ...dims.filter((d) => d.id !== 'type' && d.id !== 'source').map((d) => [`Daily - ${d.label}s`, `Each day, per ${d.label.toLowerCase()}`]),
        ['Weekdays - Campaigns', 'Average per weekday'],
        ['Sizes - Campaigns', 'How big the donations were'],
      ],
    });
    dims.forEach((d) => {
      const list = [...all[d.id]].sort((a, b) => (showAmount ? b.amount - a.amount : b.n - a.n));
      const t = list.reduce((s, r) => ({ n: s.n + r.n, amount: s.amount + r.amount }), { n: 0, amount: 0 });
      const head = [d.label, ...(d.id !== 'campaign' ? ['Main campaign'] : []), 'Donations',
        ...(showAmount ? ['Amount', 'Avg donation', 'Amount per day', 'Share of amount'] : ['Donations per day', 'Share']),
        'Days with donations', 'First donation', 'Last donation', 'Best day', showAmount ? 'Best day amount' : 'Best day donations',
        'Previous donations', ...(showAmount ? ['Previous amount', 'Change in amount'] : []), 'Change in donations'];
      sheets.push({
        name: `${d.label}s`,
        widths: [d.id === 'ad' ? 52 : 36, ...(d.id !== 'campaign' ? [26] : []), ...head.slice(d.id !== 'campaign' ? 2 : 1).map(() => 16)],
        rows: [
          head.map(H),
          ...list.map((r) => [
            r.name, ...(d.id !== 'campaign' ? [r.cause] : []), r.n,
            ...(showAmount
              ? [money(r.amount), money(r.avg), money(r.amount / days.length), { v: t.amount ? r.amount / t.amount : 0, s: 'pct' }]
              : [{ v: r.n / days.length, s: 'dec' }, { v: t.n ? r.n / t.n : 0, s: 'pct' }]),
            r.activeDays, r.firstDay ? longDay(r.firstDay) : '—', r.lastDay ? longDay(r.lastDay) : '—',
            r.bestDay ? longDay(r.bestDay.day) : '—', r.bestDay ? money(val(r.bestDay)) : '',
            r.prevN, ...(showAmount ? [money(r.prevAmount), ch(r.amount, r.prevAmount)] : []), ch(r.n, r.prevN),
          ]),
          [{ v: 'Total', s: 'bold' }, ...(d.id !== 'campaign' ? [''] : []), { v: t.n, s: 'bold' }, ...(showAmount ? [{ v: Math.round(t.amount), s: 'inr' }] : [])],
        ],
      });
    });
    dims.filter((d) => d.id !== 'type' && d.id !== 'source').forEach((d) => {
      const list = [...all[d.id]].filter((r) => r.n > 0).sort((a, b) => (showAmount ? b.amount - a.amount : b.n - a.n));
      const head = ['Date', 'Day', ...list.flatMap((r) => (showAmount ? [`${r.name} ₹`, `${r.name} #`] : [r.name])),
        ...(showAmount ? ['Total ₹'] : []), 'Total #', 'Did more'];
      sheets.push({
        name: `Daily - ${d.label}s`,
        widths: [14, 11, ...list.flatMap(() => (showAmount ? [18, 9] : [18])), 14, 9, 30],
        rows: [
          head.map(H),
          ...days.map((day) => {
            const slots = list.map((r) => r.byDay[day] || { n: 0, amount: 0 });
            const lead = list.reduce((b, r, i) => (val(slots[i]) > 0 && (!b || val(slots[i]) > b.v) ? { r, v: val(slots[i]) } : b), null);
            return [
              day, WEEKDAYS[weekdayOf(day)].slice(0, 3),
              ...slots.flatMap((s) => (showAmount ? [money(s.amount), s.n] : [s.n])),
              ...(showAmount ? [money(slots.reduce((t, s) => t + s.amount, 0))] : []),
              slots.reduce((t, s) => t + s.n, 0),
              lead ? lead.r.name : '—',
            ];
          }),
        ],
      });
    });
    const camps = [...all[dims[0].id]].filter((r) => r.n > 0).sort((a, b) => (showAmount ? b.amount - a.amount : b.n - a.n));
    sheets.push({
      name: 'Weekdays - Campaigns',
      widths: [14, ...camps.map(() => 22)],
      rows: [
        ['Weekday', ...camps.map((r) => `${r.name} (avg ${showAmount ? '₹' : 'donations'} per day)`)].map(H),
        ...WEEKDAYS.map((w, i) => [w, ...camps.map((r) => (weekdayCount[i]
          ? (showAmount ? money(r.weekday[i].amount / weekdayCount[i]) : { v: r.weekday[i].n / weekdayCount[i], s: 'dec' })
          : '—'))]),
      ],
    });
    sheets.push({
      name: 'Sizes - Campaigns',
      widths: [36, ...SIZES.flatMap(() => [16, 10])],
      rows: [
        ['Campaign', ...SIZES.flatMap(([label]) => [label, '%'])].map(H),
        ...camps.map((r) => [r.name, ...r.sizes.flatMap((n) => [n, { v: r.n ? n / r.n : 0, s: 'pct' }])]),
      ],
    });
    downloadXlsx(`sikhaid-report-${days[0]}-to-${days[days.length - 1]}.xlsx`, sheets);
  };

  return (
    <>
      <section className="adm-panel adm-panel-pad">
        <div className="adm-an-report-head">
          <div>
            <h2 className="adm-an-title">Full report · {periodText}</h2>
            <p className="adm-sub">Compared with the {days.length} {days.length === 1 ? 'day' : 'days'} before: {prevText} · {sourceText}</p>
          </div>
          <button type="button" className="adm-btn adm-btn-primary" onClick={download}>Download Excel report</button>
        </div>
      </section>

      <Stats
        items={[
          { label: 'Donations', value: total.n.toLocaleString('en-IN'), hint: `${changeText(total.n, total.prevN)} vs previous (${total.prevN.toLocaleString('en-IN')})`, icon: 'heart' },
          ...(showAmount ? [
            { label: 'Amount', value: inr(total.amount), hint: `${changeText(total.amount, total.prevAmount)} vs previous (${inr(total.prevAmount)})`, icon: 'rupee' },
            { label: 'Average donation', value: inr(total.n ? total.amount / total.n : 0), hint: `Previous ${inr(total.prevN ? total.prevAmount / total.prevN : 0)}`, icon: 'support' },
            { label: 'Amount per day', value: inr(total.amount / days.length), hint: `Previous ${inr(total.prevAmount / days.length)}`, icon: 'calendar' },
          ] : [
            { label: 'Donations per day', value: (total.n / days.length).toLocaleString('en-IN', { maximumFractionDigits: 1 }), hint: `Previous ${(total.prevN / days.length).toLocaleString('en-IN', { maximumFractionDigits: 1 })}`, icon: 'calendar' },
          ]),
        ]}
      />

      <section className="adm-panel adm-panel-pad">
        {dims.length > 1 && (
          <div className="adm-quick-days adm-an-tabs" role="group" aria-label="Report by">
            {dims.map((d) => (
              <button key={d.id} type="button" aria-pressed={dimId === d.id} onClick={() => setDimId(d.id)}>{d.label}s ({(all[d.id] || []).filter((r) => r.n > 0).length})</button>
            ))}
          </div>
        )}
        <h2 className="adm-an-title">{dimOf(dimId).label}s in detail</h2>
        <p className="adm-sub adm-an-note">Tap a column name to sort. Change is against the period before.</p>
        <div className="adm-table-wrap">
          <table className="adm-table adm-an-report">
            <thead>
              <tr>
                {COLS.map((c) => (
                  <th key={c.id}>
                    <button type="button" className="adm-an-sort" onClick={() => setSort((s) => ({ col: c.id, desc: s.col === c.id ? !s.desc : !c.text }))}>
                      {c.label}{sort.col === c.id ? (sort.desc ? ' ↓' : ' ↑') : ''}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.key} className={r.n === 0 ? 'adm-an-faded' : undefined}>
                  {COLS.map((c) => <td key={c.id}>{c.id === 'name' ? <b>{cell(c, r)}</b> : cell(c, r)}</td>)}
                </tr>
              ))}
              <tr className="adm-an-total">
                <td>Total</td>
                {dimId !== 'campaign' && <td />}
                <td>{total.n.toLocaleString('en-IN')}</td>
                {showAmount && <td>{inr(total.amount)}</td>}
                {showAmount && <td>{inr(total.n ? total.amount / total.n : 0)}</td>}
                <td>{fmt((showAmount ? total.amount : total.n) / days.length)}</td>
                <td>100%</td>
                <td />
                <td />
                <td>{showAmount ? inr(total.prevAmount) : total.prevN.toLocaleString('en-IN')}</td>
                <td><span className={changeTone(showAmount ? total.amount : total.n, showAmount ? total.prevAmount : total.prevN)}>{changeText(showAmount ? total.amount : total.n, showAmount ? total.prevAmount : total.prevN)}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {onScreen.length > 0 && (
        <>
          <section className="adm-panel adm-panel-pad">
            <h2 className="adm-an-title">Day by day</h2>
            <p className="adm-sub adm-an-note">
              {topRows.length > TOP_ON_SCREEN ? `Top ${TOP_ON_SCREEN} here; the Excel file has all ${topRows.length}. ` : ''}The highest each day is highlighted.
            </p>
            <div className="adm-table-wrap">
              <table className="adm-table adm-an-days">
                <thead>
                  <tr>
                    <th>Date</th>
                    {onScreen.map((r) => <th key={r.key}>{r.name}</th>)}
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {[...days].reverse().map((day) => {
                    const values = onScreen.map((r) => (r.byDay[day] ? val(r.byDay[day]) : 0));
                    const max = Math.max(...values);
                    const all2 = topRows.reduce((t, r) => t + (r.byDay[day] ? val(r.byDay[day]) : 0), 0);
                    return (
                      <tr key={day}>
                        <td>{longDay(day)}</td>
                        {onScreen.map((r, i) => (
                          <td key={r.key} className={max > 0 && values[i] === max ? 'adm-an-win' : undefined} style={{ '--c': '#e07b1a' }}>
                            {r.byDay[day] ? fmt(values[i]) : '—'}
                            {r.byDay[day] && showAmount && <small className="adm-sub"> · {r.byDay[day].n}</small>}
                          </td>
                        ))}
                        <td><b>{fmt(all2)}</b></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="adm-panel adm-panel-pad">
            <h2 className="adm-an-title">By weekday</h2>
            <p className="adm-sub adm-an-note">Average {showAmount ? 'amount' : 'donations'} on each weekday in these dates.</p>
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Weekday</th>
                    {onScreen.map((r) => <th key={r.key}>{r.name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {WEEKDAYS.map((w, i) => (
                    <tr key={w}>
                      <td>{w}</td>
                      {onScreen.map((r) => {
                        const avgs = WEEKDAYS.map((_, j) => (weekdayCount[j] ? val(r.weekday[j]) / weekdayCount[j] : 0));
                        const best = Math.max(...avgs);
                        return (
                          <td key={r.key} className={best > 0 && avgs[i] === best ? 'adm-an-win' : undefined} style={{ '--c': '#16a34a' }}>
                            {weekdayCount[i] ? fmt(avgs[i]) : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="adm-panel adm-panel-pad">
            <h2 className="adm-an-title">Donation sizes</h2>
            <p className="adm-sub adm-an-note">How many donations fell in each amount band.</p>
            <div className="adm-table-wrap">
              <table className="adm-table adm-an-days">
                <thead>
                  <tr>
                    <th>{dimOf(dimId).label}</th>
                    {SIZES.map(([label]) => <th key={label}>{label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {onScreen.map((r) => (
                    <tr key={r.key}>
                      <td><b>{r.name}</b></td>
                      {r.sizes.map((n, i) => (
                        <td key={SIZES[i][0]}>{n ? <>{n} <small className="adm-sub">· {Math.round((n / r.n) * 100)}%</small></> : '—'}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </>
  );
}
