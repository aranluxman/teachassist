# Fix it yourself

**Start here every time: open <https://ta.intelligentautomations.ca/status.html>.**
It tests each part of the app and says which one is broken.

Think of the app as a restaurant:

| Part | Restaurant version | What breaks when it's down |
| --- | --- | --- |
| Cloudflare (our server) | The waiter | Everything |
| TeachAssist (`ta.yrdsb.ca`) | The kitchen, run by the school board | Sign-in and new marks |
| Gemini | The expert you phone for advice | Ask AI only |
| Supabase | The storage room | Online backup only |

If the kitchen is closed, hiring a new waiter doesn't help. So find the broken
part first, then fix only that part.

## What to do for each result

### TeachAssist: "Not answering", "Down" or "Refusing us"

1. On your phone, turn Wi-Fi off and open <https://ta.yrdsb.ca>.
2. **It doesn't load:** the school board's server is down. You can't fix it. Wait.
3. **It loads:** the board is blocking or dropping our server. Redeploying won't
   help. Contact the board's IT, or get help with the code.

Students who signed in before can still open their saved marks.

### Ask AI: "Key rejected" or "Not set up"

1. Make a new key at <https://aistudio.google.com/apikey>.
2. Cloudflare → Workers & Pages → **teachassist** → Settings → Variables and secrets.
3. Edit `GEMINI_API_KEY`, paste the new key, save it as a **Secret**.
4. Redeploy (below). A new key does nothing until you redeploy.

Never put the key in the code, a chat or a screenshot.

"Out of quota" means the free limit is used up. It comes back by itself.
The status page checks the key and the model, but it can't always see that the
quota is used up. If the page says Working and Ask AI still fails, read the
message in the chat.

### Cloud backup: "Down"

Open <https://supabase.com> and pick the project. If it says **Paused**, press **Restore**.

### Everything is broken right after an update: roll back

1. Cloudflare → Workers & Pages → **teachassist** → Deployments.
2. Find the last deployment that worked.
3. **⋯ → Rollback to this deployment.**

That is an undo button. Use it first and find the bug later.

### Redeploy

Cloudflare → Workers & Pages → **teachassist** → Deployments → newest one → **⋯ → Retry deployment.**

## Still stuck?

Send these three things to whoever is helping you:

1. A screenshot of the status page.
2. The "Support code" under the sign-in error (for example `TA_TIMEOUT`).
3. What changed last: a new key, an update, or nothing.

Never send a password, a student number or an API key.
