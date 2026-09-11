# Workout Log

A tiny personal workout tracker: log workouts by name (Push Day, Pull Day, Skill Work, etc.),
add exercises with per-set reps/weight, and see what you did last time for each exercise
right when you're picking your working weight. No backend, no App Store — it's a static
web app you install to your iPhone home screen (PWA), and it stores your data in a private
GitHub repo via the GitHub API.

## How storage works

- Your workout data lives in `data.json` inside a **private** GitHub repo you create (kept
  separate from this app's code repo, which has to stay public for free GitHub Pages).
- The app talks to that repo directly from your phone's browser using a **fine-grained
  personal access token** scoped only to that one repo. The token is stored only in the
  browser's local storage — it's never sent anywhere except `api.github.com`.
- A local cache (also in the browser) means the app loads instantly and still works offline;
  it syncs to GitHub in the background and retries automatically once you're back online.
- Every save is a git commit, so your workout history has a full version log for free.

## One-time setup

### 1. Create two repos on GitHub

- **App repo** (public) — e.g. `workout-tracker`. This hosts the app itself via GitHub Pages.
- **Data repo** (private) — e.g. `workout-data`. This holds nothing but your `data.json`;
  the app creates that file automatically on first sync.

### 2. Push this code to the app repo, enable Pages

```bash
cd WorkoutApp
git init
git add .
git commit -m "Initial workout tracker"
git branch -M main
git remote add origin https://github.com/<you>/workout-tracker.git
git push -u origin main
```

Then in the app repo on GitHub: **Settings → Pages → Source: Deploy from branch → main → /(root)**.
Your app will be live at `https://<you>.github.io/workout-tracker/` within a minute or two.

### 3. Create a fine-grained personal access token

Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens
→ Generate new token**.

- Resource owner: your account
- Repository access: **Only select repositories** → pick your `workout-data` repo
- Permissions: **Contents → Read and write**
- Generate, and copy the token (starts with `github_pat_…`) — you won't see it again.

### 4. Install the app on your iPhone

Open the Pages URL in Safari → Share → **Add to Home Screen**. It'll launch full-screen,
no browser UI, like a real app.

### 5. Connect it to your data repo

Open the app → tap the ⚙︎ settings icon → fill in:

- GitHub username
- Data repo name (`workout-data`)
- Branch (`main`)
- The token from step 3

Tap **Save**. The sync dot at the top turns green once it's connected.

## Using it

Three tabs, always available:

- **History** (home screen): every past workout, newest first. Tap one to see full detail,
  or delete it.
- **Exercises**: every exercise you've ever logged, grouped by category (searchable), so you
  can pull up the full set/rep history for one specific lift.
- **Workout**: name it, set the date, then repeatedly pick a category → pick or type an
  exercise → the app shows what you logged for that exercise last time → enter this
  session's sets (reps + weight per set) → add it to the workout. Tap **Finish & Save**
  when done, or **Discard Workout** to throw it away.

The Workout tab is sticky: once you've started one, switching to History or Exercises to
check past sessions never loses it — tap Workout again and you're right back where you left
off. The in-progress workout is also saved to the browser after every change, so if the app
gets reloaded or killed in the background (iOS does this if you switch apps for a while),
reopening it restores the workout exactly as you left it instead of starting you over.

- **Settings**: manage GitHub connection, edit the category list, and export a raw JSON
  backup any time.

## Notes / limitations

- This is intentionally single-user and low-ceremony — no accounts, no server.
- If you ever edit data from two devices while offline at the same time, the second sync
  will detect the conflict, pull the latest from GitHub, and ask you to redo your last
  change rather than silently overwriting anything.
- iOS can occasionally clear a home-screen web app's local cache if it's unused for a long
  time — that's fine, since GitHub is the source of truth and the app re-syncs on open.
