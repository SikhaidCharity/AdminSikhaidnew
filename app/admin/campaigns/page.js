'use client';

import { useMemo, useState } from 'react';
import { CARD_LINES, getCampaignGallery, getCampaignStoryBlocks, getCampaignUpdates } from '@/lib/campaign-defaults';
import { adminApi } from '@/lib/admin-api';
import {
  Badge, ConfirmDelete, Field, LoadState, MediaInput, Modal, PageHead, Pager, Stats, Toast,
  SlugField, downloadCsv, formatDate, inr, slugify, useCollection, usePaged, useToast, WebsiteStatus, siteLink } from '../_ui/shared';

const STATUSES = ['Ongoing', 'Active emergency', 'Completed', 'Seasonal'];
const GROUPS = ['Emergency', 'Hunger', 'Healthcare', 'Women', 'Youth', 'Community'];
const TYPES = [['flood', 'Flood / disaster'], ['hunger', 'Hunger / langar'], ['health', 'Health'], ['youth', 'Youth'], ['community', 'Community']];
const DEFAULT_AMOUNTS = [500, 1500, 2500, 5000];
const STORY_PARTS = [1, 2, 3];

const emptyCampaign = () => ({
  title: '', subtitle: '', blurb: '', category: '', group: 'Emergency', type: 'flood', location: '',
  ctaText: 'Donate Now', donateMessage: '', donateHighlight: '', status: 'Ongoing', publishStatus: 'draft', urgent: false, hideRaised: false,
  raised: 0, goal: 100000, donors: 0, days: null, img: '', tone: '#3E5872',
  donationAmounts: DEFAULT_AMOUNTS, suggestedAmount: 2500, minAmount: 300,
  quote: '', quoteAuthor: '',
});

// The editor shows what the page currently displays, including the standard text and photos.
function toForm(campaign) {
  const isNew = !campaign.slug;
  const story = isNew ? {} : getCampaignStoryBlocks(campaign);
  const gallery = isNew ? [] : getCampaignGallery(campaign);
  const updates = isNew ? [] : getCampaignUpdates(campaign);
  return {
    ...campaign,
    donationAmounts: campaign.donationAmounts || DEFAULT_AMOUNTS,
    suggestedAmount: campaign.suggestedAmount ?? 2500,
    minAmount: !campaign.minAmount || Number(campaign.minAmount) === 100 ? 300 : campaign.minAmount,
    ctaText: campaign.ctaText || 'Donate Now',
    cardLine: campaign.cardLine || CARD_LINES[campaign.slug] || '',
    publishStatus: campaign.publishStatus || 'published',
    story,
    gallery,
    updates,
    original: { story, gallery, updates },
  };
}

// Standard content is only saved once someone changes it, so the page keeps following its defaults.
function toRecord(form) {
  const { story, gallery, updates, original, ...rest } = form;
  const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
  const record = {
    ...rest,
    raised: Number(form.raised) || 0,
    goal: Number(form.goal) || 0,
    donors: Number(form.donors) || 0,
    days: form.days === '' || form.days === null ? null : Number(form.days),
    donationAmounts: form.donationAmounts.map(Number),
    suggestedAmount: Number(form.suggestedAmount) || 0,
    minAmount: Number(form.minAmount) || 300,
  };
  // The standard card line isn't saved, so it can still be improved later for every campaign.
  record.cardLine = String(form.cardLine || '').trim();
  if (record.cardLine === CARD_LINES[form.slug]) record.cardLine = '';
  if (changed(story, original.story)) record.storyOverride = story;
  if (changed(gallery, original.gallery)) record.gallery = gallery;
  if (changed(updates, original.updates)) {
    record.updates = updates.map((u) => ({ ...u, title: `Update - ${u.date}` }));
  }
  // Students to Adopt: each keeps a fixed id (the website's adopt links and donations use it).
  if (Array.isArray(form.students)) {
    record.students = form.students
      .filter((st) => String(st.name || '').trim())
      .map((st) => ({ ...st, name: String(st.name).trim(), id: st.id || `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}` }));
  }
  return record;
}

export default function CampaignsPage() {
  const { items, error, loading, reload, setItems } = useCollection('campaigns');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [publishFilter, setPublishFilter] = useState('all');
  // 'order' = the order the website shows them in (move with ↑ / ↓).
  const [sortBy, setSortBy] = useState('order');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [toast, showToast] = useToast();

  const all = useMemo(() => items || [], [items]);
  const publishOf = (c) => c.publishStatus || 'published';

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all
      .filter(
        (c) =>
          (statusFilter === 'all' || c.status === statusFilter) &&
          (publishFilter === 'all' || publishOf(c) === publishFilter) &&
          (!q || `${c.title} ${c.category} ${c.location}`.toLowerCase().includes(q))
      )
      .sort((a, b) => (sortBy === 'order' ? 0 : new Date(b[sortBy] || 0) - new Date(a[sortBy] || 0)));
  }, [all, query, statusFilter, publishFilter, sortBy]);

  // Moving campaigns needs the whole list in website order, with nothing filtered out.
  const canReorder = sortBy === 'order' && !query.trim() && statusFilter === 'all' && publishFilter === 'all';
  const { rows: pageRows, page, pageCount, setPage } = usePaged(rows, canReorder ? 1000 : 15);

  const saveOrder = async (next) => {
    const before = all;
    setItems(next);
    try {
      await adminApi.saveAll('campaigns', next.map((c) => c.slug));
      showToast('Order saved. The website updates in about a minute.');
    } catch (e) {
      setItems(before);
      showToast(e.message);
    }
  };
  const move = (index, to) => {
    const next = all.slice();
    const [item] = next.splice(index, 1);
    next.splice(Math.max(0, Math.min(next.length, to)), 0, item);
    saveOrder(next);
  };

  const onSaved = (saved, isNew) => {
    setItems((current) => (isNew ? [saved, ...current] : current.map((c) => (c.slug === saved.slug ? saved : c))));
    setEditing(null);
    showToast(publishOf(saved) === 'published' ? 'Campaign saved and live on this copy of the site' : 'Campaign saved as draft');
  };

  const exportRows = () => {
    downloadCsv(
      'sikhaid-campaigns.csv',
      ['Title', 'Category', 'Status', 'Publish Status', 'Raised', 'Donors', 'Updated'],
      rows.map((c) => [c.title, c.category, c.status, publishOf(c), c.raised, c.donors, formatDate(c.updatedAt)])
    );
  };

  return (
    <main className="adm-page">
      <PageHead title="Campaign Management" subtitle="Add, edit or delete campaign pages and their donation cards.">
        <button type="button" className="adm-btn" onClick={exportRows} disabled={rows.length === 0}>Export CSV</button>
        <button type="button" className="adm-btn adm-btn-primary" onClick={() => setEditing(toForm(emptyCampaign()))}>New Campaign</button>
      </PageHead>
      <WebsiteStatus />

      <Stats
        items={[
          { label: 'Total Campaigns', value: all.length },
          { label: 'Ongoing', value: all.filter((c) => c.status !== 'Completed').length },
          { label: 'Completed', value: all.filter((c) => c.status === 'Completed').length },
          { label: 'Drafts', value: all.filter((c) => publishOf(c) === 'draft').length },
        ]}
      />

      <section className="adm-panel">
        <div className="adm-filters">
          <input type="search" aria-label="Search campaigns" placeholder="Search title, category, location…" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} />
          <select aria-label="Filter by status" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
            <option value="all">All Status</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select aria-label="Filter by publish status" value={publishFilter} onChange={(e) => { setPublishFilter(e.target.value); setPage(1); }}>
            <option value="all">All Publish Status</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
          </select>
          <select aria-label="Sort by" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
            <option value="order">Website order</option>
            <option value="updatedAt">Updated Date</option>
            <option value="createdAt">Created Date</option>
          </select>
        </div>

        <LoadState loading={loading} error={error} onRetry={reload} loadingText="Loading campaigns..." />
        {items && rows.length === 0 && <p className="adm-empty">No campaigns found.</p>}

        {rows.length > 0 && (
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  {canReorder && <th>Position</th>}
                  <th>Title</th>
                  <th>Category</th>
                  <th>Raised</th>
                  <th>Status</th>
                  <th>Publish Status</th>
                  <th>Updated</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((c, index) => (
                  <tr key={c.slug}>
                    {canReorder && (
                      <td className="adm-order-cell">
                        <b>{index + 1}</b>
                        <div className="adm-order-btns">
                          <button type="button" className="adm-btn adm-btn-small" disabled={index === 0} onClick={() => move(index, 0)} title="Move to top" aria-label={`Move ${c.title} to the top`}>⤒</button>
                          <button type="button" className="adm-btn adm-btn-small" disabled={index === 0} onClick={() => move(index, index - 1)} aria-label={`Move ${c.title} up`}>↑</button>
                          <button type="button" className="adm-btn adm-btn-small" disabled={index === all.length - 1} onClick={() => move(index, index + 1)} aria-label={`Move ${c.title} down`}>↓</button>
                        </div>
                      </td>
                    )}
                    <td className="adm-title-cell">
                      <div className="adm-with-thumb">
                        {c.img && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={c.img} alt="" loading="lazy" />
                        )}
                        <b>{c.title}</b>
                      </div>
                    </td>
                    <td>{c.category}</td>
                    <td className="adm-nowrap">{inr(c.raised)}</td>
                    <td><Badge tone={c.status === 'Completed' ? 'grey' : c.urgent ? 'red' : 'blue'}>{c.status}</Badge></td>
                    <td><Badge tone={publishOf(c) === 'published' ? 'green' : 'grey'}>{publishOf(c) === 'published' ? 'Published' : 'Draft'}</Badge></td>
                    <td className="adm-nowrap">{formatDate(c.updatedAt)}</td>
                    <td className="adm-actions">
                      {publishOf(c) === 'published' && (
                        <a className="adm-btn adm-btn-small" href={siteLink(`/campaigns/${c.slug}`)} target="_blank" rel="noreferrer">View</a>
                      )}
                      <button type="button" className="adm-btn adm-btn-small" onClick={() => setEditing(toForm(c))}>Edit</button>
                      <button type="button" className="adm-btn adm-btn-small adm-btn-danger-line" onClick={() => setDeleting(c)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager page={page} pageCount={pageCount} total={rows.length} onPage={setPage} />
      </section>

      {editing && <CampaignForm initial={editing} onCancel={() => setEditing(null)} onSaved={onSaved} />}

      {deleting && (
        <ConfirmDelete
          title="Delete Campaign"
          name={deleting.title}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            await adminApi.remove('campaigns', deleting.slug);
            setItems((current) => current.filter((c) => c.slug !== deleting.slug));
            setDeleting(null);
            showToast('Campaign deleted');
          }}
        />
      )}
      <Toast message={toast} />
    </main>
  );
}

function CampaignForm({ initial, onCancel, onSaved }) {
  const isNew = !initial.slug;
  const [form, setForm] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const set = (field, value) => setForm((current) => ({ ...current, [field]: value }));
  // While creating, the slug follows the title until someone edits it by hand.
  const [slugEdited, setSlugEdited] = useState(false);
  const setTitle = (title) =>
    setForm((current) => ({ ...current, title, ...(isNew && !slugEdited ? { slug: slugify(title) } : {}) }));
  const setStory = (field, value) => setForm((current) => ({ ...current, story: { ...current.story, [field]: value } }));
  const setAmount = (index, value) =>
    set('donationAmounts', form.donationAmounts.map((amount, i) => (i === index ? value.replace(/[^0-9]/g, '') : amount)));

  const save = async (e) => {
    e.preventDefault();
    const missing = [['Title', form.title], ['Short Description', form.blurb], ['Category', form.category], ['Location', form.location]]
      .filter(([, value]) => !String(value || '').trim())
      .map(([label]) => label);
    if (missing.length) {
      setError(`Please fill in: ${missing.join(', ')}.`);
      return;
    }
    if (form.donationAmounts.some((a) => Number(a) < Number(form.minAmount))) {
      setError('Each donation amount must be at least the minimum amount.');
      return;
    }
    if (!form.donationAmounts.map(Number).includes(Number(form.suggestedAmount))) {
      setError('Please choose the Suggested Amount again, because the amounts changed.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const record = toRecord(form);
      const saved = isNew ? await adminApi.create('campaigns', record) : await adminApi.update('campaigns', initial.slug, record);
      onSaved(saved, isNew);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal
      wide
      title={isNew ? 'New Campaign' : `Edit: ${initial.title}`}
      onClose={onCancel}
      footer={
        <>
          {error && <span className="adm-error adm-foot-error" role="alert">{error}</span>}
          <button type="button" className="adm-btn" onClick={onCancel}>Cancel</button>
          <button type="submit" form="campaign-form" className="adm-btn adm-btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Campaign'}</button>
        </>
      }
    >
      <form id="campaign-form" className="adm-form" onSubmit={save}>
        <Section title="Basic Information">
          <Field label="Title *"><input type="text" value={form.title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <SlugField
            value={form.slug}
            locked={!isNew}
            base="/campaigns/"
            onChange={(slug) => { setSlugEdited(true); set('slug', slug); }}
          />
          <Field label="Card line" hint="One line under the title on the campaign cards (home page and campaigns page), e.g. “Your support can help us provide langar every day.”">
            <input type="text" maxLength={90} value={form.cardLine || ''} onChange={(e) => set('cardLine', e.target.value)} />
          </Field>
          <Field label="Subtitle"><input type="text" value={form.subtitle || ''} onChange={(e) => set('subtitle', e.target.value)} /></Field>
          <Field label="Short Description *" hint="The top banner shows its first two sentences.">
            <textarea rows={3} value={form.blurb || ''} onChange={(e) => set('blurb', e.target.value)} />
          </Field>
          <div className="adm-grid-2">
            <Field label="Category *"><input type="text" value={form.category || ''} onChange={(e) => set('category', e.target.value)} /></Field>
            <Field label="Location *"><input type="text" value={form.location || ''} onChange={(e) => set('location', e.target.value)} /></Field>
            <Field label="Campaign Filter Group" hint="Which filter it appears under on the campaigns page.">
              <select value={form.group} onChange={(e) => set('group', e.target.value)}>
                {GROUPS.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
            </Field>
            <Field label="Campaign Type" hint="Sets the standard text and photos used when none are added.">
              <select value={form.type} onChange={(e) => set('type', e.target.value)}>
                {TYPES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </Field>
            <Field label="Status *">
              <select value={form.status} onChange={(e) => set('status', e.target.value)}>
                {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="Publish Status *" hint="Drafts are hidden from the website.">
              <select value={form.publishStatus} onChange={(e) => set('publishStatus', e.target.value)}>
                <option value="draft">Draft</option>
                <option value="published">Published</option>
              </select>
            </Field>
          </div>
          <label className="adm-check">
            <input type="checkbox" checked={Boolean(form.urgent)} onChange={(e) => set('urgent', e.target.checked)} />
            Mark as an emergency (red badge)
          </label>
          <label className="adm-check">
            <input type="checkbox" checked={!form.hideRaised} onChange={(e) => set('hideRaised', !e.target.checked)} />
            Show money raised on the campaign page (amount, donors and bar). When off, trust points show there instead.
          </label>
          <MediaInput label="Main Campaign Image" value={form.img} onChange={(url) => set('img', url)} />
        </Section>

        <Section title="Donation Card" hint="What donors see when they press Donate on this campaign.">
          <div className="adm-grid-4">
            {form.donationAmounts.map((amount, index) => (
              <Field key={index} label={`Amount ${index + 1} (₹)`}>
                <input type="text" inputMode="numeric" value={amount} onChange={(e) => setAmount(index, e.target.value)} />
              </Field>
            ))}
          </div>
          <div className="adm-grid-2">
            <Field label="Suggested Amount" hint="Selected first and marked Suggested on the card.">
              <select value={form.suggestedAmount} onChange={(e) => set('suggestedAmount', Number(e.target.value))}>
                {form.donationAmounts.map((amount, index) => <option key={index} value={amount}>{inr(amount)}</option>)}
              </select>
            </Field>
            <Field label="Minimum Amount (₹)">
              <input type="text" inputMode="numeric" value={form.minAmount} onChange={(e) => set('minAmount', e.target.value.replace(/[^0-9]/g, ''))} />
            </Field>
            <Field label="CTA Button Text" hint="The main Donate button on the campaign page.">
              <input type="text" value={form.ctaText} onChange={(e) => set('ctaText', e.target.value)} />
            </Field>
            <Field label="Donate-Page Highlight Line" hint="Short bold line at the top of the card.">
              <input type="text" value={form.donateHighlight || ''} onChange={(e) => set('donateHighlight', e.target.value)} />
            </Field>
          </div>
          <Field label="Donate-Page Message" hint="Short message under the highlight line.">
            <textarea rows={2} value={form.donateMessage || ''} onChange={(e) => set('donateMessage', e.target.value)} />
          </Field>
          <DonateColorField
            value={form.donateColor || ''}
            style={form.donateStyle === 'gradient' ? 'gradient' : 'solid'}
            ctaText={form.ctaText}
            onChange={(color) => set('donateColor', color)}
            onStyle={(style) => set('donateStyle', style)}
          />
        </Section>

        <Section title="Raised So Far" hint="The website shows ‘₹ raised from N donors’. Every payment received after you save is added to these automatically.">
          <div className="adm-grid-4">
            <Field label="Raised (₹)"><input type="number" min="0" value={form.raised} onChange={(e) => set('raised', e.target.value)} /></Field>
            <Field label="Donors"><input type="number" min="0" value={form.donors} onChange={(e) => set('donors', e.target.value)} /></Field>
            <Field label="Days Left" hint="Blank if ongoing."><input type="number" min="0" value={form.days ?? ''} onChange={(e) => set('days', e.target.value)} /></Field>
          </div>
        </Section>

        <Section title="Full Description" hint={isNew ? 'Leave a part blank to use the standard text and photo for this campaign type.' : 'Three paragraphs, each followed by a photo card.'}>
          {STORY_PARTS.map((n) => (
            <div className="adm-repeat" key={n}>
              <h4>Part {n}</h4>
              <Field label={`Paragraph ${n}`}>
                <textarea rows={5} value={form.story[`p${n}`] || ''} onChange={(e) => setStory(`p${n}`, e.target.value)} />
              </Field>
              <MediaInput label={`Image ${n}`} value={form.story[`img${n}`]} onChange={(url) => setStory(`img${n}`, url)} />
              <div className="adm-grid-2">
                <Field label="Image Label"><input type="text" value={form.story[`img${n}Tag`] || ''} onChange={(e) => setStory(`img${n}Tag`, e.target.value)} /></Field>
                <Field label="Image Caption"><input type="text" value={form.story[`img${n}Caption`] || ''} onChange={(e) => setStory(`img${n}Caption`, e.target.value)} /></Field>
              </div>
            </div>
          ))}
        </Section>

        <Section title="Quote Card">
          <Field label="Quote"><textarea rows={2} value={form.quote || ''} onChange={(e) => set('quote', e.target.value)} /></Field>
          <Field label="Quote Author"><input type="text" value={form.quoteAuthor || ''} onChange={(e) => set('quoteAuthor', e.target.value)} /></Field>
        </Section>

        <Repeater
          title="Field Updates"
          hint="The newest update goes first."
          items={form.updates}
          blank={{ date: '', desc: '', img: '', verified: '' }}
          onChange={(list) => set('updates', list)}
          render={(item, update) => (
            <>
              <div className="adm-grid-2">
                <Field label="Date"><input type="text" placeholder="18 Oct" value={item.date || ''} onChange={(e) => update({ date: e.target.value })} /></Field>
                <Field label="Verified Label"><input type="text" value={item.verified || ''} onChange={(e) => update({ verified: e.target.value })} /></Field>
              </div>
              <Field label="What happened"><textarea rows={3} value={item.desc || ''} onChange={(e) => update({ desc: e.target.value })} /></Field>
              <MediaInput label="Image" value={item.img} onChange={(url) => update({ img: url })} />
            </>
          )}
        />

        {/* Adopt a Child (SikhAid Siksha): the students shown on /campaigns/<slug>/adopt. */}
        {(form.slug === 'sikhaid-siksha' || form.students?.length > 0) && (
          <Repeater
            title="Students to Adopt"
            hint="Shown on the campaign's Adopt a Child page. Tick Adopted once a student has a sponsor; they stay on the page marked Adopted. Remove a student to take them off the page."
            items={form.students || []}
            blank={{ name: '', age: '', grade: '', school: '', location: '', about: '', img: '', adopted: false }}
            onChange={(list) => set('students', list)}
            render={(item, update) => (
              <>
                <div className="adm-grid-2">
                  <Field label="Name"><input type="text" value={item.name || ''} onChange={(e) => update({ name: e.target.value })} /></Field>
                  <Field label="Age"><input type="text" placeholder="11" value={item.age || ''} onChange={(e) => update({ age: e.target.value })} /></Field>
                  <Field label="Class"><input type="text" placeholder="Class 6" value={item.grade || ''} onChange={(e) => update({ grade: e.target.value })} /></Field>
                  <Field label="School"><input type="text" value={item.school || ''} onChange={(e) => update({ school: e.target.value })} /></Field>
                  <Field label="Location"><input type="text" placeholder="Cuttack, Odisha" value={item.location || ''} onChange={(e) => update({ location: e.target.value })} /></Field>
                </div>
                <Field label="About the student" hint="Two or three short lines: their dream, their family, why the fees matter.">
                  <textarea rows={3} value={item.about || ''} onChange={(e) => update({ about: e.target.value })} />
                </Field>
                <MediaInput label="Photo" value={item.img} onChange={(url) => update({ img: url })} />
                <label className="adm-check">
                  <input type="checkbox" checked={Boolean(item.adopted)} onChange={(e) => update({ adopted: e.target.checked })} />
                  Adopted (has a sponsor)
                </label>
              </>
            )}
          />
        )}

        <Repeater
          title="Gallery Images"
          hint={isNew ? 'Leave empty to use the standard photos for this campaign type.' : undefined}
          items={form.gallery}
          blank={{ src: '', caption: '', tag: '' }}
          onChange={(list) => set('gallery', list)}
          render={(item, update) => (
            <>
              <MediaInput label="Image" value={item.src} onChange={(url) => update({ src: url })} />
              <div className="adm-grid-2">
                <Field label="Label"><input type="text" value={item.tag || ''} onChange={(e) => update({ tag: e.target.value })} /></Field>
                <Field label="Caption"><input type="text" value={item.caption || ''} onChange={(e) => update({ caption: e.target.value })} /></Field>
              </div>
            </>
          )}
        />
      </form>
    </Modal>
  );
}

// Colour of this campaign's Donate buttons and its donation card. Empty = the standard blue.
const DONATE_COLORS = [
  ['', 'Standard navy'],
  ['#1A237E', 'Indigo'],
  ['#F6A21A', 'Saffron'],
  ['#F97316', 'Orange'],
  ['#DC2626', 'Red'],
  ['#15803D', 'Green'],
  ['#0F766E', 'Teal'],
  ['#6D28D9', 'Purple'],
];
// The website's standard Donate colour when a campaign doesn't choose one (same as lib/donate-color.js there).
const STANDARD_COLOR = '#121A4A';
const STANDARD_GRADIENT = 'linear-gradient(120deg, #0a1f5c 0%, #1650a8 60%, #3f8fdd 100%)';
const darker = (hex, amount) => {
  const n = parseInt(hex.slice(1), 16);
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c * (1 - amount)).toString(16).padStart(2, '0')).join('')}`;
};
// What fills the Donate button on the website: the colour on its own, or a gradient of it.
const fillOf = (color, style) => {
  if (style === 'gradient') return color ? `linear-gradient(120deg, ${darker(color, 0.35)} 0%, ${color} 100%)` : STANDARD_GRADIENT;
  return color || STANDARD_COLOR;
};
// Dark text on light colours, white text on dark ones.
const textOn = (hex) => {
  const n = parseInt(String(hex).replace('#', ''), 16);
  if (Number.isNaN(n)) return '#fff';
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62 ? '#121A4A' : '#fff';
};

function DonateColorField({ value, style, ctaText, onChange, onStyle }) {
  const custom = value && !DONATE_COLORS.some(([c]) => c.toLowerCase() === value.toLowerCase());
  return (
    <Field label="Donate Button & Card Colour" hint="Used for this campaign's Donate buttons, and the selected amount and Continue to Payment button on its donation card.">
      <div className="adm-choice" role="radiogroup" aria-label="Donate button style">
        {[['solid', 'Solid'], ['gradient', 'Gradient']].map(([id, label]) => (
          <button key={id} type="button" role="radio" aria-checked={style === id} onClick={() => onStyle(id)}>{label}</button>
        ))}
      </div>
      <div className="adm-colors">
        {DONATE_COLORS.map(([color, name]) => (
          <button
            key={name}
            type="button"
            className="adm-swatch"
            aria-label={name}
            aria-pressed={(value || '') === color}
            title={name}
            style={{ background: color || STANDARD_COLOR }}
            onClick={() => onChange(color)}
          />
        ))}
        <label className="adm-swatch adm-swatch-pick" title="Pick any colour" aria-pressed={Boolean(custom)} style={custom ? { background: value } : undefined}>
          <input type="color" aria-label="Pick any colour" value={value || '#1650A8'} onChange={(e) => onChange(e.target.value.toUpperCase())} />
          {!custom && <span aria-hidden="true">+</span>}
        </label>
        <span className="adm-color-preview" style={{ background: fillOf(value, style), color: textOn(value || STANDARD_COLOR) }}>
          {ctaText || 'Donate Now'}
        </span>
      </div>
    </Field>
  );
}

function Section({ title, hint, children }) {
  return (
    <fieldset className="adm-section">
      <legend>{title}</legend>
      {hint && <p className="adm-hint">{hint}</p>}
      {children}
    </fieldset>
  );
}

function Repeater({ title, hint, items, blank, onChange, render }) {
  const replace = (index, patch) => onChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const move = (index, direction) => {
    const next = items.slice();
    const [item] = next.splice(index, 1);
    next.splice(index + direction, 0, item);
    onChange(next);
  };
  return (
    <Section title={`${title} (${items.length})`} hint={hint}>
      {items.map((item, index) => (
        <div className="adm-repeat" key={index}>
          <div className="adm-repeat-bar">
            <h4>{index + 1}</h4>
            <div>
              <button type="button" className="adm-btn adm-btn-small" disabled={index === 0} onClick={() => move(index, -1)} aria-label="Move up">↑</button>
              <button type="button" className="adm-btn adm-btn-small" disabled={index === items.length - 1} onClick={() => move(index, 1)} aria-label="Move down">↓</button>
              <button type="button" className="adm-btn adm-btn-small adm-btn-danger-line" onClick={() => onChange(items.filter((_, i) => i !== index))}>Remove</button>
            </div>
          </div>
          {render(item, (patch) => replace(index, patch))}
        </div>
      ))}
      <button type="button" className="adm-btn adm-btn-small" onClick={() => onChange([...items, { ...blank }])}>+ Add</button>
    </Section>
  );
}
