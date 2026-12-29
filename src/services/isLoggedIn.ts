import { supabase } from '@/integrations/supabase/client';

/**
 * Whether this is still the account that is logged in. Another tab can change the
 * login before this one hears of it, and a database function that takes the user
 * from the login would then write for the other account.
 */
export const isLoggedIn = async (userId: string) => {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id === userId;
};
