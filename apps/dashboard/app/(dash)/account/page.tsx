import { cookies } from 'next/headers';
import { SESSION_COOKIE, mustChangePassword, readSessionToken } from '@/lib/auth';
import { PasswordForm } from '../password-form';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = { title: 'Account · poly-bot' };

/** Your login: change the password. Linked from the header. */
export default async function AccountPage() {
  const session = await readSessionToken((await cookies()).get(SESSION_COOKIE)?.value);
  const weak = session ? await mustChangePassword(session.username).catch(() => false) : false;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Account</h1>
          <p className="sub">Signed in as {session?.username ?? '—'} · logging in takes this password and a code sent to Telegram</p>
        </div>
      </div>
      {weak ? (
        <div className="card warn-card">
          <b>Your password is still the old default, which is published in the git history.</b> Live requests are refused until
          you change it.
        </div>
      ) : null}
      <section className="card">
        <div className="card-head">
          <h2>Change password</h2>
          <span className="spacer" />
          <span className="stamp">at least 12 characters</span>
        </div>
        <div style={{ padding: '15px 17px' }}>
          <PasswordForm />
        </div>
      </section>
    </>
  );
}
