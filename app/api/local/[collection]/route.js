import { after } from 'next/server';
import { afterDonation } from '@/lib/certificates';
import { donorIdFor, recordDonation } from '@/lib/donors';
import { tagDonors } from '@/lib/donor-tags';
import {
  ORDERED,
  SINGLETONS,
  cleanDonation,
  cleanSubmission,
  createItem,
  isCollection,
  isDisabled,
  notAvailable,
  readCollection,
  replaceCollection,
} from '@/lib/local-store';
import { guard, sectionsForCollection } from '@/lib/admin-users';
import { donationView, donationVisible, redactDonation } from '@/lib/admin-sections';
import { websiteOrigin, withSiteOrigin } from '@/lib/paths';
import { quickSync } from '@/lib/live-sync';

// Lists that hold records from the live site: bring in anything new before showing them.
const FROM_LIVE = new Set(['donations', 'submissions', 'donors']);

// The website sends form entries and donations from its own address.
const cors = () => ({
  'Access-Control-Allow-Origin': websiteOrigin(),
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  Vary: 'Origin',
});

function handleOPTIONS() {
  return new Response(null, { status: 204, headers: cors() });
}

// Signed in, and allowed to use a section this collection belongs to.
async function allowed(request, collection, write) {
  const { response } = await guard(request, sectionsForCollection(collection, { write }));
  return response;
}

export async function GET(request, { params }) {
  const { collection } = await params;
  if (isDisabled() || !isCollection(collection)) return notAvailable();
  const { user, response: denied } = await guard(request, sectionsForCollection(collection, { write: false }));
  if (denied) return denied;
  // After the list is sent, so it doesn't wait; the page picks up anything new on its next check.
  if (FROM_LIVE.has(collection)) after(() => quickSync().catch((err) => console.error('live quick sync failed', err)));
  const list = await readCollection(collection);
  // Donations: only what this user may see (User Management → Donations view).
  if (collection === 'donations') {
    const view = donationView(user);
    // who / punjabi: for Analytics → Repeat donors, which counts donors without needing their details.
    const tagged = await tagDonors(list.filter((d) => donationVisible(d, view)));
    return Response.json(tagged.map((d) => redactDonation(d, view)));
  }
  return Response.json(list);
}

// Website visitors can only add a form entry. Donations are recorded only after Razorpay confirms the
// payment (app/api/pay). Anything else needs sign-in.
const PUBLIC_CLEANERS = { submissions: cleanSubmission };

async function handlePOST(request, { params }) {
  const { collection } = await params;
  if (isDisabled() || !isCollection(collection) || SINGLETONS.has(collection)) return notAvailable();
  const body = await request.json().catch(() => null);

  const cleaner = PUBLIC_CLEANERS[collection];
  if (cleaner) {
    const record = cleaner(body);
    if (!record) return Response.json({ error: 'Invalid entry' }, { status: 400, headers: cors() });
    // Every donation belongs to a donor account, made automatically from the donor's email or phone.
    if (collection === 'donations') record.donorId = donorIdFor(record.donor);
    const saved = await createItem(collection, record);
    // Every donation gets a receipt; the minimum amount or more also gets an 80G certificate. A problem there must
    // never stop the donation from being recorded, so it runs on its own.
    if (collection === 'donations') {
      await recordDonation(saved).catch((e) => console.error('Donor account not updated:', e));
      // after(): runs once the reply is sent, and the hosted server waits for it to finish.
      after(() => afterDonation(saved).catch((e) => console.error('Receipt / 80G failed:', e)));
    }
    return Response.json({ id: saved.id }, { status: 201, headers: cors() });
  }

  const denied = await allowed(request, collection, true);
  if (denied) return denied;
  if (!body?.title && !body?.name) return Response.json({ error: 'A title or name is required.' }, { status: 400 });
  return Response.json(await createItem(collection, body), { status: 201 });
}

// Saves a single-record section, or the display order of an ordered list.
export async function PUT(request, { params }) {
  const { collection } = await params;
  if (isDisabled() || !(SINGLETONS.has(collection) || ORDERED.has(collection))) return notAvailable();
  const denied = await allowed(request, collection, true);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  // Campaigns: the website order, sent as addresses only. Reordered from the saved records here,
  // so a reorder never overwrites a campaign's details with an older copy.
  if (collection === 'campaigns') {
    if (!Array.isArray(body) || !body.every((s) => typeof s === 'string')) return Response.json({ error: 'Invalid order' }, { status: 400 });
    const current = await readCollection('campaigns');
    const rank = new Map(body.map((slug, i) => [slug, i]));
    const ordered = current.slice().sort((a, b) => (rank.get(a.slug) ?? 1e6) - (rank.get(b.slug) ?? 1e6));
    return Response.json(await replaceCollection('campaigns', ordered));
  }
  const validShape = SINGLETONS.has(collection) ? body && !Array.isArray(body) : Array.isArray(body);
  if (!validShape) return Response.json({ error: 'Invalid data' }, { status: 400 });
  return Response.json(await replaceCollection(collection, body));
}

export const OPTIONS = withSiteOrigin(handleOPTIONS);
export const POST = withSiteOrigin(handlePOST);
