import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';

// Every build talks to the live project, unless the environment names another
// one. Only the browser tests against the test project do, see e2e/testproject/.
const SUPABASE_URL: string =
  import.meta.env.VITE_SUPABASE_URL || 'https://ynzxzhpivcmkpipanltd.supabase.co';

// Publishable key, the replacement for the legacy anon key. It is meant to be
// public: it carries the same low privileges, so Row Level Security is what
// actually protects the data. Rotate it in Settings > API Keys.
const SUPABASE_PUBLISHABLE_KEY: string =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_sBcTFu5no9hYn6qamFrLxQ_6a-629u6';

// Import the supabase client like this:
// import { supabase } from "@/integrations/supabase/client";

export const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
