// What Analytics needs to count donors without seeing who they are. Server-only.
//   who      the same short code for every donation of one donor, and no way back to the donor
//            (a keyed hash of their account id, so it can't be matched against an email).
//   punjabi  the donor's name looks Punjabi: Singh, Kaur, or a common Punjabi surname. The website asks
//            for no address or state, so the name is the only sign; Analytics shows it as an estimate.
import { createHmac } from 'node:crypto';
import { donorIdFor } from './donors';
import { sessionSecret } from './admin-users';

const PUNJABI = new RegExp(`\\b(${[
  'singh', 'kaur', 'sandhu', 'sidhu', 'gill', 'dhillon', 'grewal', 'brar', 'bajwa', 'randhawa', 'cheema', 'virk', 'sekhon',
  'mann', 'bains', 'chahal', 'aulakh', 'dhaliwal', 'johal', 'kang', 'khaira', 'sohal', 'sohi', 'toor', 'aujla', 'bhullar',
  'chhina', 'ghuman', 'hundal', 'pannu', 'sarna', 'walia', 'ahluwalia', 'bedi', 'sodhi', 'chawla', 'arora', 'kohli', 'bhatia',
  'sethi', 'ahuja', 'bawa', 'chadha', 'chopra', 'khurana', 'malhotra', 'kapoor', 'khanna', 'mehra', 'sehgal', 'uppal',
  'wadhwa', 'bindra', 'oberoi', 'suri', 'sahni', 'sawhney', 'duggal', 'narang', 'sachdeva', 'kalra', 'bhasin', 'gulati',
].join('|')})\\b`, 'i');

export const looksPunjabi = (name) => PUNJABI.test(String(name || ''));

export async function tagDonors(list) {
  const secret = await sessionSecret();
  return list.map((d) => {
    const id = d.donorId || donorIdFor(d.donor);
    return {
      ...d,
      who: id ? createHmac('sha256', `${secret}:who`).update(id).digest('hex').slice(0, 16) : '',
      punjabi: looksPunjabi(d.donor?.name),
    };
  });
}
