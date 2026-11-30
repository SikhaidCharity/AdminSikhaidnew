'use client';

// Analytics: how campaigns do day by day, and how two or three of them compare. Reads the same donations
// as the Donations page (only what this user may see) and changes nothing.
import { useEffect, useMemo, useRef, useState } from 'react';
import { LoadState, PageHead, Stats, inr, useCollection } from '../_ui/shared';
import { useAdmin } from '../_ui/AdminGate';
import { donationView } from '@/lib/admin-sections';
import { UTM_FILTERS } from '@/lib/utm-filters';

const DAY = 24 * 60 * 60 * 1000;
// One colour per campaign, in the order they are picked.
const COLORS = ['#e07b1a', '#3157d5', '#16a34a', '#c2255c', '#7c3aed', '#0e8a9a'];
const MAX_PICK = COLORS.length;

// "2026-11-18" in the admin's own time zone (matches the Donations page).
const dayOf = (value) => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const monthOf = (day) => day.slice(0, 7);
const addDays = (day, n) => dayOf(new Date(new Date(`${day}T12:00:00`).getTime() + n * DAY));
const shortDay = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const longDay = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const monthName = (month) => new Date(`${month}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
// Ad copies (langar-sewa-ad-1, …-testing-2) count under their campaign.
const baseSlug = (slug) => String(slug || '').replace(/-(ad|testing)-?\d+-?$/, '');
// Ad names as Meta sends them (Langar_Sewa_OT_Test_LP_11102026), easier to read with spaces.
const tidy = (v) => String(v || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
const NO_TAG = '__none';

// What to compare. Ad campaign, ad, type and source come from the UTM tags of each donation.
const COMPARE_BY = [
  { id: 'campaign', label: 'Campaign', hint: 'Langar Sewa, Mission Garmahat…',
    key: (d) => baseSlug(d.causeSlug) || String(d.cause || 'Other').trim().toLowerCase(), name: (d, key) => String(d.cause || key).trim() },
  { id: 'adCampaign', label: 'Ad campaign', utm: true, hint: 'Each campaign in Meta / Google Ads',
    key: (d) => d.utm?.utm_campaign || NO_TAG, name: (d) => (d.utm?.utm_campaign ? tidy(d.utm.utm_campaign) : 'No ad (organic / direct)') },
  { id: 'ad', label: 'Ad', utm: true, hint: 'Each ad, by its ad ID (utm_content)',
    key: (d) => d.utm?.utm_content || NO_TAG,
    name: (d) => (d.utm?.utm_content
      ? (/^\d{6,}$/.test(d.utm.utm_content) ? `Ad …${d.utm.utm_content.slice(-6)}${d.utm.utm_campaign ? ` · ${tidy(d.utm.utm_campaign)}` : ''}` : tidy(d.utm.utm_content))
      : 'No ad (organic / direct)') },
  { id: 'type', label: 'Ad type', utm: true, hint: 'VA, Video, IMG…',
    key: (d) => d.utm?.utm_medium || NO_TAG, name: (d) => d.utm?.utm_medium || 'No ad (organic / direct)' },
  { id: 'source', label: 'Ad source', utm: true, hint: 'Meta, Instagram, Google…',
    key: (d) => String(d.utm?.utm_source || '').toLowerCase() || NO_TAG, name: (d) => d.utm?.utm_source || 'No ad (organic / direct)' },
];

const dimOf = (id) => COMPARE_BY.find((c) => c.id === id) || COMPARE_BY[0];

const short = (n) => (n >= 100000 ? `${(n / 100000).toFixed(n >= 1000000 ? 0 : 1)}L` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));

export default function AnalyticsPage() {
  const { items, error, loading, reload } = useCollection('donations');
  const { user } = useAdmin();
  const view = donationView(user);
  const canUtm = donationView(user).utm === true;
  const mySources = view.utmSources;
  const [now] = useState(() => Date.now());
  const today = dayOf(now);

  // Dates: a whole month, or the last N days.
  const [range, setRange] = useState('month');
  const [month, setMonth] = useState(monthOf(today));
  const [metric, setMetric] = useState(view.amount ? 'amount' : 'count');
  const [chart, setChart] = useState('line');
  const [source, setSource] = useState('all');
  const [picked, setPicked] = useState(null); // null = the top 3 for these dates
  const [by, setBy] = useState('campaign');
  const dimId = canUtm ? by : 'campaign';
  const dim = dimOf(dimId);
  // Within one campaign only (e.g. compare the Langar ads with each other). '' = every campaign.
  const [within, setWithin] = useState('');

  const { start, end } = useMemo(() => {
    if (range === 'month') {
      const first = `${month}-01`;
      const last = addDays(`${monthOf(addDays(first, 32))}-01`, -1);
      return { start: first, end: last > today ? today : last };
    }
    const n = Number(range);
    return { start: addDays(today, -(n - 1)), end: today };
  }, [range, month, today]);

  const days = useMemo(() => {
    const list = [];
    for (let d = start; d <= end && list.length < 400; d = addDays(d, 1)) list.push(d);
    return list;
  }, [start, end]);

  // Paid one-time and first monthly donations (no sign-ups waiting, no test payments), from this user's sources.
  const donations = useMemo(() => {
    const filter = (canUtm && UTM_FILTERS.find((f) => f.id === source)) || UTM_FILTERS[0];
    return (items || []).filter((d) => d.paymentStatus !== 'mandate' && d.test !== true && d.extra?.test !== true
      && (!canUtm || filter.test(d.utm || {})));
  }, [items, source, canUtm]);

  // Every campaign in these dates: totals, and each day's donations and amount.
  const campaigns = useMemo(() => {
    const dim = dimOf(dimId);
    const map = new Map();
    donations.forEach((d) => {
      const day = dayOf(d.createdAt);
      if (!day || day < start || day > end) return;
      if (within && dim.id !== 'campaign' && (baseSlug(d.causeSlug) || String(d.cause || 'Other').trim().toLowerCase()) !== within) return;
      const key = dim.key(d);
      const c = map.get(key) || { key, names: new Map(), n: 0, amount: 0, byDay: {} };
      c.n += 1;
      c.amount += Number(d.grandTotal) || 0;
      const slot = c.byDay[day] || (c.byDay[day] = { n: 0, amount: 0 });
      slot.n += 1;
      slot.amount += Number(d.grandTotal) || 0;
      const name = dim.name(d, key);
      c.names.set(name, (c.names.get(name) || 0) + 1);
      map.set(key, c);
    });
    return [...map.values()]
      .map((c) => ({ ...c, name: [...c.names].sort((a, b) => b[1] - a[1])[0][0] }))
      .sort((a, b) => (metric === 'amount' ? b.amount - a.amount : b.n - a.n));
  }, [donations, start, end, metric, dimId, within]);
  // The website campaigns in these dates, for "Within".
  const causes = useMemo(() => {
    const map = new Map();
    donations.forEach((d) => {
      const day = dayOf(d.createdAt);
      if (!day || day < start || day > end) return;
      const key = baseSlug(d.causeSlug) || String(d.cause || 'Other').trim().toLowerCase();
      if (!map.has(key)) map.set(key, { key, name: String(d.cause || key).trim(), n: 0 });
      map.get(key).n += 1;
    });
    return [...map.values()].sort((a, b) => b.n - a.n);
  }, [donations, start, end]);
  const dims = COMPARE_BY.filter((c) => !c.utm || canUtm);
  const changeBy = (id) => { setBy(id); setPicked(null); if (id === 'campaign') setWithin(''); };

  const shown = useMemo(() => {
    const keys = picked || campaigns.slice(0, 3).map((c) => c.key);
    return keys.map((k) => campaigns.find((c) => c.key === k)).filter(Boolean);
  }, [picked, campaigns]);
  const colorOf = (key) => COLORS[(picked || shown.map((c) => c.key)).indexOf(key) % COLORS.length];

  const valueOf = (c, day) => {
    const slot = c.byDay[day];
    if (!slot) return 0;
    return metric === 'amount' ? slot.amount : slot.n;
  };
  const fmt = (v) => (metric === 'amount' ? inr(v) : Math.round(v).toLocaleString('en-IN'));

  const toggle = (key) => {
    const current = picked || shown.map((c) => c.key);
    if (current.includes(key)) setPicked(current.filter((k) => k !== key));
    else if (current.length < MAX_PICK) setPicked([...current, key]);
  };

  // Who did more each day, among the campaigns being compared.
  const leaders = useMemo(() => days.map((day) => {
    let best = null;
    shown.forEach((c) => {
      const v = valueOf(c, day);
      if (v > 0 && (!best || v > best.v)) best = { c, v };
    });
    return best;
  }), [days, shown, metric]); // eslint-disable-line react-hooks/exhaustive-deps
  const wins = Object.fromEntries(shown.map((c) => [c.key, leaders.filter((l) => l?.c.key === c.key).length]));

  const months = useMemo(() => {
    const set = new Set([monthOf(today)]);
    (items || []).forEach((d) => { const day = dayOf(d.createdAt); if (day) set.add(monthOf(day)); });
    return [...set].sort().reverse();
  }, [items, today]);

  const totalAmount = shown.reduce((s, c) => s + c.amount, 0);
  const totalCount = shown.reduce((s, c) => s + c.n, 0);
  const periodText = range === 'month' ? monthName(month) : `Last ${range} days`;

  return (
    <main className="adm-page">
      <PageHead title="Analytics" subtitle="Day-wise trends per campaign, and how campaigns compare.">
        <button type="button" className="adm-btn" onClick={reload}>Refresh</button>
      </PageHead>

      <section className="adm-panel adm-panel-pad adm-an-controls">
        <div className="adm-an-row">
          <span className="adm-an-label">Dates</span>
          <div className="adm-quick-days" role="group" aria-label="Dates">
            <button type="button" aria-pressed={range === 'month'} onClick={() => setRange('month')}>Month</button>
            {['7', '14', '30', '90'].map((n) => (
              <button key={n} type="button" aria-pressed={range === n} onClick={() => setRange(n)}>{n} days</button>
            ))}
          </div>
          {range === 'month' && (
            <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}>
              {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
            </select>
          )}
        </div>
        <div className="adm-an-row">
          {view.amount && (
            <>
              <span className="adm-an-label">Show</span>
              <div className="adm-quick-days" role="group" aria-label="Show">
                <button type="button" aria-pressed={metric === 'amount'} onClick={() => setMetric('amount')}>Amount</button>
                <button type="button" aria-pressed={metric === 'count'} onClick={() => setMetric('count')}>Donations</button>
              </div>
            </>
          )}
          <span className="adm-an-label">Graph</span>
          <div className="adm-quick-days" role="group" aria-label="Graph">
            <button type="button" aria-pressed={chart === 'line'} onClick={() => setChart('line')}>Line</button>
            <button type="button" aria-pressed={chart === 'bar'} onClick={() => setChart('bar')}>Bars</button>
          </div>
          {canUtm && (
            <select aria-label="Ad source" value={source} onChange={(e) => setSource(e.target.value)}>
              {UTM_FILTERS.filter((f) => f.id === 'all' || !mySources.length || mySources.includes(f.id)).map((f) => (
                <option key={f.id} value={f.id}>{f.id === 'all' ? (mySources.length ? 'All my sources' : 'All sources') : f.label}</option>
              ))}
            </select>
          )}
        </div>
        {dims.length > 1 && (
          <div className="adm-an-row">
            <span className="adm-an-label">Compare by</span>
            <div className="adm-quick-days" role="group" aria-label="Compare by">
              {dims.map((c) => (
                <button key={c.id} type="button" title={c.hint} aria-pressed={dim.id === c.id} onClick={() => changeBy(c.id)}>{c.label}</button>
              ))}
            </div>
            {dim.id !== 'campaign' && (
              <select aria-label="Within campaign" value={within} onChange={(e) => { setWithin(e.target.value); setPicked(null); }}>
                <option value="">Every campaign</option>
                {causes.map((c) => <option key={c.key} value={c.key}>Only {c.name} ({c.n})</option>)}
              </select>
            )}
          </div>
        )}
        <div className="adm-an-row adm-an-picks">
          <span className="adm-an-label">Compare</span>
          {campaigns.length === 0 && <span className="adm-sub">No donations in these dates</span>}
          {campaigns.map((c) => {
            const on = shown.some((s) => s.key === c.key);
            return (
              <button key={c.key} type="button" className="adm-an-chip" aria-pressed={on} style={on ? { '--c': colorOf(c.key) } : undefined}
                onClick={() => toggle(c.key)} disabled={!on && shown.length >= MAX_PICK}>
                <i aria-hidden="true" />{c.name} <small>{metric === 'amount' ? inr(c.amount) : c.n}</small>
              </button>
            );
          })}
        </div>
      </section>

      <LoadState loading={loading} error={error} onRetry={reload} loadingText="Loading donations..." />

      {items && shown.length > 0 && (
        <>
          <Stats
            items={[
              { label: view.amount ? 'Amount (compared)' : 'Donations (compared)', value: view.amount ? inr(totalAmount) : totalCount.toLocaleString('en-IN'), hint: periodText, icon: view.amount ? 'rupee' : 'heart' },
              { label: 'Donations', value: totalCount.toLocaleString('en-IN'), hint: `${shown.length} compared · by ${dim.label.toLowerCase()}`, icon: 'heart' },
              { label: metric === 'amount' ? 'Amount per day' : 'Donations per day', value: fmt((metric === 'amount' ? totalAmount : totalCount) / days.length), hint: `Over ${days.length} ${days.length === 1 ? 'day' : 'days'}`, icon: 'calendar' },
              ...(view.amount ? [{ label: 'Average donation', value: inr(totalCount ? totalAmount / totalCount : 0), hint: 'Amount ÷ donations', icon: 'support' }] : []),
            ]}
          />

          <section className="adm-panel adm-panel-pad">
            <h2 className="adm-an-title">{metric === 'amount' ? 'Amount' : 'Donations'} per day · {periodText}</h2>
            <Legend shown={shown} colorOf={colorOf} />
            <DayChart days={days} series={shown.map((c) => ({ key: c.key, name: c.name, color: colorOf(c.key), values: days.map((d) => valueOf(c, d)) }))} type={chart} fmt={fmt} />
          </section>

          <section className="adm-panel adm-panel-pad">
            <h2 className="adm-an-title">How they compare</h2>
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>{dim.label}</th>
                    <th>Donations</th>
                    {view.amount && <th>Amount</th>}
                    {view.amount && <th>Avg donation</th>}
                    <th>{metric === 'amount' ? 'Amount per day' : 'Donations per day'}</th>
                    <th>Best day</th>
                    <th>Days it did more</th>
                    {view.amount && <th>Share</th>}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c) => {
                    const best = days.reduce((b, d) => (valueOf(c, d) > (b ? valueOf(c, b) : 0) ? d : b), null);
                    return (
                      <tr key={c.key}>
                        <td><span className="adm-an-dot" style={{ background: colorOf(c.key) }} />{c.name}</td>
                        <td>{c.n.toLocaleString('en-IN')}</td>
                        {view.amount && <td><b>{inr(c.amount)}</b></td>}
                        {view.amount && <td>{inr(c.amount / c.n)}</td>}
                        <td>{fmt((metric === 'amount' ? c.amount : c.n) / days.length)}</td>
                        <td>{best ? `${shortDay(best)} · ${fmt(valueOf(c, best))}` : '—'}</td>
                        <td>{wins[c.key] || 0} of {days.length}</td>
                        {view.amount && <td>{totalAmount ? Math.round((c.amount / totalAmount) * 100) : 0}%</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="adm-panel adm-panel-pad">
            <h2 className="adm-an-title">Day by day</h2>
            <p className="adm-sub adm-an-note">The campaign that did more on each day is highlighted.</p>
            <div className="adm-table-wrap">
              <table className="adm-table adm-an-days">
                <thead>
                  <tr>
                    <th>Date</th>
                    {shown.map((c) => <th key={c.key}>{c.name}</th>)}
                    <th>Did more</th>
                  </tr>
                </thead>
                <tbody>
                  {[...days].reverse().map((day, i) => {
                    const lead = leaders[days.length - 1 - i];
                    return (
                      <tr key={day}>
                        <td>{longDay(day)}</td>
                        {shown.map((c) => {
                          const on = lead?.c.key === c.key;
                          return (
                            <td key={c.key} className={on ? 'adm-an-win' : undefined} style={on ? { '--c': colorOf(c.key) } : undefined}>
                              {c.byDay[day] ? (metric === 'amount' ? inr(c.byDay[day].amount) : c.byDay[day].n) : '—'}
                              {c.byDay[day] && metric === 'amount' && <small className="adm-sub"> · {c.byDay[day].n}</small>}
                            </td>
                          );
                        })}
                        <td>{lead ? <b style={{ color: colorOf(lead.c.key) }}>{lead.c.name}</b> : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </main>
  );
}

function Legend({ shown, colorOf }) {
  return (
    <div className="adm-an-legend">
      {shown.map((c) => <span key={c.key}><i style={{ background: colorOf(c.key) }} />{c.name}</span>)}
    </div>
  );
}

// Line or bar chart of each campaign per day. Hover (or tap) a day to see every campaign's number.
function DayChart({ days, series, type, fmt }) {
  const wrap = useRef(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(300, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const H = 300;
  const pad = { l: 52, r: 12, t: 12, b: 30 };
  const w = width - pad.l - pad.r;
  const h = H - pad.t - pad.b;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  // A round top for the scale: 1, 2 or 5 times a power of ten.
  const step = (() => {
    const raw = max / 4;
    const p = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw);
  })();
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const slot = w / days.length;
  const x = (i) => pad.l + slot * (i + 0.5);
  const y = (v) => pad.t + h - (v / top) * h;
  const labelEvery = Math.max(1, Math.ceil(days.length / Math.floor(w / 44)));
  const barW = Math.max(2, Math.min(18, (slot * 0.8) / series.length));

  const pick = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientX - box.left - pad.l) / slot);
    setHover(i >= 0 && i < days.length ? i : null);
  };

  return (
    <div className="adm-an-chart" ref={wrap}>
      <svg width={width} height={H} role="img" aria-label="Day-wise chart" onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke="#e1e4ee" />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#5b617c">{short(t)}</text>
          </g>
        ))}
        {days.map((d, i) => (i % labelEvery === 0 ? (
          <text key={d} x={x(i)} y={H - 10} textAnchor="middle" fontSize="11" fill="#5b617c">{shortDay(d)}</text>
        ) : null))}
        {hover !== null && <rect x={pad.l + slot * hover} y={pad.t} width={slot} height={h} fill="#121a4a" opacity="0.05" />}
        {type === 'bar'
          ? series.map((s, si) => s.values.map((v, i) => (v > 0 ? (
            <rect key={`${s.key}-${i}`} x={x(i) - (barW * series.length) / 2 + si * barW} y={y(v)} width={barW - 1} height={pad.t + h - y(v)} rx="2" fill={s.color} />
          ) : null)))
          : series.map((s) => (
            <g key={s.key}>
              <polyline fill="none" stroke={s.color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round"
                points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
              {(days.length <= 31 || hover !== null) && s.values.map((v, i) => ((days.length <= 31 || i === hover) ? (
                <circle key={i} cx={x(i)} cy={y(v)} r={i === hover ? 4.5 : 2.5} fill={s.color} stroke="#fff" strokeWidth="1" />
              ) : null))}
            </g>
          ))}
      </svg>
      {hover !== null && (
        <div className="adm-an-tip" style={{ left: Math.min(Math.max(x(hover), 90), width - 90) }}>
          <b>{longDay(days[hover])}</b>
          {[...series].sort((a, b) => b.values[hover] - a.values[hover]).map((s) => (
            <span key={s.key}><i style={{ background: s.color }} />{s.name}<em>{fmt(s.values[hover])}</em></span>
          ))}
        </div>
      )}
    </div>
  );
}
