import { getSupabase } from './client';

export interface Profile {
  role: string;
  display_name: string | null;
  locale: 'en' | 'es';
}

/**
 * The signed-in user's profile row, read under RLS (select own row). The role is shown to the UI only to decide
 * which screen comes next; the server guard reads it again on every request and is the real control.
 * Returns null when signed out, when there is no row, or on any error.
 */
export async function getProfile(): Promise<Profile | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const id = sessionData.session?.user.id;
    if (!id) return null;
    const { data, error } = await supabase
      .from('profiles')
      .select('role, display_name, locale')
      .eq('id', id)
      .maybeSingle();
    if (error || !data) return null;
    return {
      role: String(data.role),
      display_name: data.display_name ?? null,
      locale: data.locale === 'es' ? 'es' : 'en',
    };
  } catch {
    return null;
  }
}
