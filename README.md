# DialogueDock server

[![Tests](https://github.com/AnasCoding1986/dialogue-dock-server/actions/workflows/test.yml/badge.svg)](https://github.com/AnasCoding1986/dialogue-dock-server/actions/workflows/test.yml)

The API behind [DialogueDock](https://dialoguedock.vercel.app), a community forum with three user roles and a paid membership.

Express, MongoDB, Firebase Admin, Stripe. The React front end is in [dialogue-dock-client](https://github.com/AnasCoding1986/dialogue-dock-client).

## What the server decides for itself

The browser is never trusted with these:

- **Who you are.** `/jwt` issues an API token only after Firebase confirms the caller's ID token.
- **What you can do.** Roles are read from the database on each admin request. Sign-up cannot set a role or a membership.
- **What you own.** You can delete your own posts and comments. Admins can delete any.
- **What you paid.** The server sets the price. Before it upgrades a member, it asks Stripe whether the payment succeeded, for the full amount, by the same person.
- **What others see.** Emails are stripped from public posts and comments.

## Where things are

| File | What is in it |
|---|---|
| [`index.js`](index.js) | Starts the server and connects the routes |
| [`routes/`](routes) | One file each for users, posts, comments, notifications and payments |
| [`auth.js`](auth.js) | Checks tokens and admin roles |
| [`users.js`](users.js) | Saves user records |
| [`comments-count.js`](comments-count.js) | Recounts the comments on a post |
| [`db.js`](db.js) | The MongoDB connection and collections |
| [`helpers.js`](helpers.js) | Small checks for text, IDs and errors |
| [`test/`](test) | The tests |

## Tests

```bash
npm install
npm test
```

21 tests start the real server with in-memory stand-ins for MongoDB, Stripe and Firebase. You need no accounts or keys to run them.

[`real-database.test.js`](test/real-database.test.js) also runs against a real MongoDB, for example to check that 20 clicks at once count as one vote. GitHub runs it on every push. To run it yourself, start a local MongoDB. The test deletes the `DialogueDock` database there first.

```bash
TEST_MONGO_URL=mongodb://127.0.0.1:27017 npm test
```

## Run it locally

You need Node.js 20 or later, a MongoDB Atlas cluster, a Firebase project and a Stripe test account.

```bash
cp .env.example .env   # then fill in your own values
npm start
```

The server listens on http://localhost:5000. The connection string in `db.js` names a specific Atlas cluster, so change the host to your own.

## API

| Method | Path | Who | What it does |
|---|---|---|---|
| `POST` | `/jwt` | Firebase user | Swaps a Firebase ID token for a one-hour API token |
| `GET` | `/users` | Signed in | Every user for admins, your own record otherwise |
| `POST` | `/users` | Anyone | Creates a user record |
| `GET` | `/users/role/:email` | Signed in | Role and membership |
| `PATCH` | `/users/:email` | Yourself | Upgrades your membership after Stripe confirms the payment |
| `PATCH` | `/users/admin/:id` | Admin | Makes a user an admin |
| `PATCH` | `/users/remove-admin/:id` | Super admin | Removes an admin |
| `GET` | `/allMsg` | Anyone | Posts, with `page`, `limit`, `search` and `sort` |
| `GET` | `/allMsg/:id` | Anyone | One post |
| `GET` | `/allMsg/mine` | Signed in | Your own posts |
| `POST` | `/allMsg` | Signed in | New post. Free users get five a month |
| `PATCH` | `/allMsg/upvote/:id`, `/allMsg/downvote/:id` | Signed in | Votes |
| `DELETE` | `/allMsg/:id` | Owner or admin | Deletes a post and its comments |
| `GET` | `/comments` | Anyone | Comments, with `postId` |
| `POST` | `/comments` | Signed in | New comment |
| `DELETE` | `/comments/:id` | Owner or admin | Deletes a comment and its replies |
| `GET` | `/notification` | Anyone | Announcements |
| `POST` | `/notification` | Admin | New announcement |
| `POST` | `/create-payment-intent` | Signed in | Starts a Stripe payment |
| `GET` | `/stats` | Admin | Totals for the dashboard |

## Known limits

- The first super admin is set by hand in the database.
- The server emits Socket.io events, but the hosted version runs on serverless functions, so the client polls instead.
