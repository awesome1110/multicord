import { session } from 'electron'
import { getAccounts } from './store'

const SESSION_COOKIE_LIFETIME_S = 60 * 60 * 24 * 90

/**
 * Makes logins survive a restart. Storage such as localStorage is already kept on disk,
 * but Chromium discards cookies without an expiry when the app exits. Giving those a
 * long expiry keeps them, then everything is flushed so the last writes are not lost.
 */
async function persistPartition(partition: string) {
  const ses = session.fromPartition(partition)
  try {
    const expires = Math.floor(Date.now() / 1000) + SESSION_COOKIE_LIFETIME_S
    for (const c of await ses.cookies.get({})) {
      if (!c.session || !c.domain) continue
      const host = c.domain.replace(/^\./, '')
      try {
        await ses.cookies.set({
          url: `http${c.secure ? 's' : ''}://${host}${c.path ?? '/'}`,
          name: c.name,
          value: c.value,
          domain: c.hostOnly ? undefined : c.domain,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          sameSite: c.sameSite,
          expirationDate: expires,
        })
      } catch {
        /* a cookie the store refuses to rewrite stays a session cookie */
      }
    }
    ses.flushStorageData()
    await ses.cookies.flushStore()
  } catch (err) {
    console.error('[multicord] failed to save session:', err)
  }
}

export async function persistSessions() {
  await Promise.all(getAccounts().map((a) => persistPartition(a.partition)))
}
