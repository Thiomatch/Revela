import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  "https://eetzijzdgehgjacitygr.supabase.co",
  process.env.SUPABASE_SECRET_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const userId = "de827884-0139-4236-8fc1-7a76ef64faab";

const { data, error } = await supabase.auth.admin.getUserById(userId);

if (error) throw error;

if (data.user.email !== "successmaro372@gmail.com") {
  throw new Error("Account email does not match. No changes made.");
}

const { error: updateError } = await supabase.auth.admin.updateUserById(
  userId,
  {
    app_metadata: {
      ...data.user.app_metadata,
      revela_agreement_admin: true
    }
  }
);

if (updateError) throw updateError;

console.log("SUCCESS: REVELA administrator permission granted.");
console.log("Account:", data.user.email);