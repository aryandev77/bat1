# BAT
Black Anonymous Telegram. A simple chat app: username, password, search, chat, feed.

Deploy: private GitHub repo, then Netlify > Import from GitHub.
Build command: empty. Publish directory: public. Functions directory: netlify/functions.

## Admin
Set the environment variable ADMIN_CODENAMES in Netlify (Site configuration > Environment variables) to the
usernames of the admins, separated by commas, then redeploy. Admins get an "Admin panel" in Settings:
announcements, direct messages, users (suspend, reset recovery code, remove), invite codes, reports,
and app settings (maintenance mode, open or invite-only signup, feature switches).

## Functions
- api.mjs: the whole API (path /api/*).
- cleanup.mjs: scheduled hourly, deletes feed posts whose 24 hours are over.
