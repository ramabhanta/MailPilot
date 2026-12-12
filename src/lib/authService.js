import { supabase, isSupabaseConfigured } from './supabase'

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const LOCAL_USERS_KEY = 'mailpilot_local_users_v1'
const LOCAL_SESSION_KEY = 'mailpilot_local_session_v1'
const GUEST_EMAILS_KEY = 'mailpilot_guest_sender_emails_v1'

export const GUEST_IDS = Array.from({ length: 10 }, (_, idx) => `Guest${idx + 1}`)
export const GUEST_PASSWORD = '123456'

function readJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Ignore storage quota errors
  }
}

export function resolveGuestId(identifier) {
  const clean = (identifier || '').trim()
  const match = clean.match(/^guest(10|[1-9])(?:@mailpilot\.local)?$/i)
  if (!match) return null
  return `Guest${match[1]}`
}

export function getStoredGuestSenderEmail(guestId) {
  const map = readJsonStorage(GUEST_EMAILS_KEY, {})
  return map[guestId] || ''
}

export function saveStoredGuestSenderEmail(guestId, senderEmail) {
  if (!guestId) return
  const map = readJsonStorage(GUEST_EMAILS_KEY, {})
  map[guestId] = (senderEmail || '').trim()
  writeJsonStorage(GUEST_EMAILS_KEY, map)
}

function buildLocalSession(userRecord) {
  return {
    access_token: `local-token-${userRecord.id}`,
    token_type: 'bearer',
    user: {
      id: userRecord.id,
      email: userRecord.email,
      isGuest: Boolean(userRecord.isGuest),
      isLocalOnly: true,
      user_metadata: {
        full_name: userRecord.fullName || userRecord.email,
        is_guest: Boolean(userRecord.isGuest),
      },
    },
  }
}

function isSupabaseReachabilityOrConfirmIssue(err) {
  const msg = (err?.message || '').toLowerCase()
  return (
    err instanceof TypeError ||
    /failed to fetch|networkerror|enotfound|fetch|rate limit|email not confirmed|invalid api key|apikey/i.test(
      msg
    )
  )
}

export async function getActiveSession() {
  const localSession = readJsonStorage(LOCAL_SESSION_KEY, null)
  if (localSession?.user) {
    return { session: localSession, error: null }
  }

  if (!isSupabaseConfigured) {
    return { session: null, error: null }
  }

  try {
    const { data, error } = await supabase.auth.getSession()
    if (error) {
      return { session: null, error: null }
    }
    return { session: data?.session ?? null, error: null }
  } catch {
    return { session: null, error: null }
  }
}

export async function signInUser({ identifier, password }) {
  const cleanIdentifier = (identifier || '').trim()
  if (!cleanIdentifier || !password) {
    throw new Error('Please enter your email (or Guest1–Guest10) and password.')
  }

  // 1. Built-in Guest1..Guest10 login
  const guestId = resolveGuestId(cleanIdentifier)
  if (guestId) {
    if (password !== GUEST_PASSWORD) {
      throw new Error(`Invalid password for ${guestId}. Use password: ${GUEST_PASSWORD}`)
    }
    const session = buildLocalSession({
      id: `guest-${guestId.toLowerCase()}`,
      email: guestId,
      fullName: guestId,
      isGuest: true,
    })
    writeJsonStorage(LOCAL_SESSION_KEY, session)
    return { session, mode: 'guest' }
  }

  // 2. Standard Email + Password Sign In
  const cleanEmail = cleanIdentifier.toLowerCase()
  if (!EMAIL_REGEX.test(cleanEmail)) {
    throw new Error('Enter a valid email address or a Guest ID (Guest1 to Guest10).')
  }

  const localUsers = readJsonStorage(LOCAL_USERS_KEY, {})
  const localRecord = localUsers[cleanEmail]

  if (!isSupabaseConfigured) {
    if (localRecord && localRecord.password === password) {
      const session = buildLocalSession(localRecord)
      writeJsonStorage(LOCAL_SESSION_KEY, session)
      return { session, mode: 'local' }
    }
    throw new Error(
      localRecord
        ? 'Invalid email or password.'
        : 'Account not found. Please Sign Up or use Guest1–Guest10 (password: 123456).'
    )
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password,
    })

    if (!error && data?.session) {
      localStorage.removeItem(LOCAL_SESSION_KEY)
      return { session: data.session, mode: 'supabase' }
    }

    if (error) {
      if (localRecord && localRecord.password === password) {
        const session = buildLocalSession(localRecord)
        writeJsonStorage(LOCAL_SESSION_KEY, session)
        return { session, mode: 'local' }
      }
      if (isSupabaseReachabilityOrConfirmIssue(error)) {
        if (localRecord) {
          throw new Error('Invalid email or password.')
        }
        throw new Error(
          'Account not found locally and auth server is unreachable. Please Sign Up to create an account or use Guest1–Guest10 (password: 123456).'
        )
      }
      throw new Error(error.message || 'Invalid login credentials.')
    }
  } catch (err) {
    if (localRecord && localRecord.password === password) {
      const session = buildLocalSession(localRecord)
      writeJsonStorage(LOCAL_SESSION_KEY, session)
      return { session, mode: 'local' }
    }
    if (isSupabaseReachabilityOrConfirmIssue(err)) {
      if (localRecord) {
        throw new Error('Invalid email or password.')
      }
      throw new Error(
        'Auth server is currently unreachable. Please Sign Up to create a local account or sign in as Guest1–Guest10 (password: 123456).'
      )
    }
    throw err
  }

  throw new Error('Sign in failed. Please check your credentials.')
}

export async function signUpUser({ email, password, fullName }) {
  const cleanInput = (email || '').trim()
  if (resolveGuestId(cleanInput)) {
    throw new Error(
      'Guest1–Guest10 are pre-configured guest accounts. Switch to Sign In and use password 123456.'
    )
  }

  const cleanEmail = cleanInput.toLowerCase()
  if (!EMAIL_REGEX.test(cleanEmail)) {
    throw new Error('Please enter a valid email address.')
  }
  if (!password || password.length < 6) {
    throw new Error('Password must be at least 6 characters long.')
  }

  const cleanName = (fullName || '').trim()
  const localUsers = readJsonStorage(LOCAL_USERS_KEY, {})

  if (localUsers[cleanEmail]) {
    throw new Error('An account with this email already exists. Please Sign In.')
  }

  const newLocalRecord = {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    email: cleanEmail,
    password,
    fullName: cleanName || cleanEmail.split('@')[0],
    isGuest: false,
    createdAt: new Date().toISOString(),
  }

  if (!isSupabaseConfigured) {
    localUsers[cleanEmail] = newLocalRecord
    writeJsonStorage(LOCAL_USERS_KEY, localUsers)
    const session = buildLocalSession(newLocalRecord)
    writeJsonStorage(LOCAL_SESSION_KEY, session)
    return { session, mode: 'local' }
  }

  try {
    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        data: {
          full_name: cleanName || undefined,
        },
      },
    })

    if (!error && data?.session) {
      localStorage.removeItem(LOCAL_SESSION_KEY)
      return { session: data.session, mode: 'supabase' }
    }

    if (error && /already registered|already exists/i.test(error.message || '')) {
      throw new Error('An account with this email already exists. Please Sign In.')
    }

    // If email confirmation is required OR Supabase is unreachable/rate-limited,
    // activate an immediate local session so the user can use MailPilot right away.
    localUsers[cleanEmail] = newLocalRecord
    writeJsonStorage(LOCAL_USERS_KEY, localUsers)
    const session = buildLocalSession(newLocalRecord)
    writeJsonStorage(LOCAL_SESSION_KEY, session)
    return { session, mode: 'local' }
  } catch (err) {
    if (/already exists/i.test(err?.message || '')) {
      throw err
    }
    localUsers[cleanEmail] = newLocalRecord
    writeJsonStorage(LOCAL_USERS_KEY, localUsers)
    const session = buildLocalSession(newLocalRecord)
    writeJsonStorage(LOCAL_SESSION_KEY, session)
    return { session, mode: 'local' }
  }
}

export async function signOutUser() {
  localStorage.removeItem(LOCAL_SESSION_KEY)
  if (!isSupabaseConfigured) return
  try {
    await supabase.auth.signOut()
  } catch {
    // Ignore Supabase signout errors when offline or using local/guest session
  }
}
