// Shared by the Analytics page and its Full report: dates in the admin's time zone, and what can be compared.

export const DAY = 24 * 60 * 60 * 1000;
// "2026-11-18" in the admin's own time zone (matches the Donations page).
export const dayOf = (value) => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const monthOf = (day) => day.slice(0, 7);
export const addDays = (day, n) => dayOf(new Date(new Date(`${day}T12:00:00`).getTime() + n * DAY));
export const shortDay = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
export const longDay = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
export const monthName = (month) => new Date(`${month}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
// Ad copies (langar-sewa-ad-1, …-testing-2) count under their campaign.
export const baseSlug = (slug) => String(slug || '').replace(/-(ad|testing)-?\d+-?$/, '');
// Ad names as Meta sends them (Langar_Sewa_OT_Test_LP_11102026), easier to read with spaces.
export const tidy = (v) => String(v || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
export const NO_TAG = '__none';

// What to compare. Ad campaign, ad, type and source come from the UTM tags of each donation.
export const COMPARE_BY = [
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

export const dimOf = (id) => COMPARE_BY.find((c) => c.id === id) || COMPARE_BY[0];

