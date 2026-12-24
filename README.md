# DialogueDock — Server

<div align="center">

**RESTful API backend for the DialogueDock community forum platform.**

[![Node.js](https://img.shields.io/badge/Node.js-18+-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-4-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-6-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![Stripe](https://img.shields.io/badge/Stripe-Payments-635BFF?logo=stripe&logoColor=white)](https://stripe.com/)
[![Vercel](https://img.shields.io/badge/Deployed%20on-Vercel-000?logo=vercel&logoColor=white)](https://vercel.com/)

🔗 **Live API Base URL:** `https://dialoguedockserver.vercel.app`

</div>

---

## 📖 Overview

This is the Express.js + MongoDB backend for **DialogueDock**. It handles:

- User registration, authentication (JWT), and role management
- Full CRUD for posts (messages) and comments
- Real-time events via **Socket.io**
- Membership upgrades via **Stripe** payment intents
- Admin & Super Admin protected routes with layered middleware

---

## 🛠️ Tech Stack

| Category | Technology |
|---|---|
| **Runtime** | Node.js |
| **Framework** | Express.js 4 |
| **Database** | MongoDB 6 (Atlas) |
| **Authentication** | JSON Web Tokens (`jsonwebtoken`) |
| **Real-time** | Socket.io 4 |
| **Payments** | Stripe 15 |
| **CORS** | `cors` |
| **Config** | `dotenv` |
| **Deployment** | Vercel (Serverless) |

---

## 📁 Project Structure

```
dialogue-dock-server/
├── index.js          # Main application — all routes, middleware, DB logic
├── vercel.json       # Vercel deployment configuration
├── package.json      # Dependencies and scripts
├── .env              # Environment variables (never commit this)
└── .gitignore        # Files excluded from version control
```

---

## 🗄️ Database Collections

All collections live in the **`DialogueDock`** MongoDB database:

| Collection | Description |
|---|---|
| `users` | User accounts, roles (`user` / `admin` / `superadmin`), membership status |
| `allMsg` | Posts — title, text, tag, upvotes, downvotes, comment count, timestamps |
| `comments` | Comments linked to posts via `postId` |
| `notification` | Site-wide announcements created by admins |

---

## 🔐 Middleware / Auth Guards

| Middleware | Protects | Description |
|---|---|---|
| `verifyToken` | Most write routes | Validates the `Authorization: Bearer <token>` JWT header |
| `verifyAdmin` | Admin routes | Checks the user's role is `admin` **or** `superadmin` |
| `verifySuperAdmin` | Super Admin routes | Checks the user's role is strictly `superadmin` |

---

## 📡 API Reference

### Root

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/` | — | Health check — returns `"DialogueDock is running"` |

---

### 🔑 Auth

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/jwt` | — | Checks the Firebase ID token sent as `{ idToken }` and issues a signed JWT. Returns `{ token }` |

---

### 👤 Users

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/users` | `verifyToken` | All users for admins, only your own record otherwise |
| `GET` | `/users/admin/:email` | `verifyToken` | Check if a user is admin/superadmin by email. Returns `{ admin, role }` |
| `GET` | `/users/role/:email` | `verifyToken` | Get full role info for a user. Returns `{ role, isAdmin, isSuperAdmin, membership }` |
| `POST` | `/users` | — | Register a new user (skips if email already exists) |
| `PATCH` | `/users/:email` | `verifyToken` | Upgrade your own membership after Stripe confirms `{ paymentIntentId }` was paid in full |
| `PATCH` | `/users/admin/:id` | `verifyToken` + `verifyAdmin` | Promote a user to `admin` role (cannot promote superadmin) |
| `PATCH` | `/users/remove-admin/:id` | `verifyToken` + `verifySuperAdmin` | Demote an admin back to regular user (super admin only) |

---

### 📝 Posts (`/allMsg`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/allMsg` | — | Get paginated posts. Supports `?page`, `?limit`, `?search`, `?sort=newest\|popular` |
| `GET` | `/allMsg/:id` | — | Get a single post by MongoDB `_id` |
| `GET` | `/allMsg/count/:email` | `verifyToken` | Get the post count for a specific user (used to enforce free-tier limit) |
| `GET` | `/allMsg/mine` | `verifyToken` | Every post by the signed-in user |
| `POST` | `/allMsg` | `verifyToken` | Create a new post. Free users are limited to **5 posts per month** |
| `PATCH` | `/allMsg/upvote/:id` | `verifyToken` | Increment the upvote count by 1 |
| `PATCH` | `/allMsg/downvote/:id` | `verifyToken` | Increment the downvote count by 1 |
| `PATCH` | `/allMsg/commentsCount/:id` | `verifyToken` | Recalculate a post's comment count |
| `DELETE` | `/allMsg/:id` | `verifyToken` | Delete your own post, or any post as an admin |

> **Free-tier limit:** Users without `membership: "member"` can create a maximum of **5 posts per month**.  
> **Real-time:** `POST /allMsg` emits a `new-post` Socket.io event to all connected clients.

---

### 💬 Comments

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/comments` | — | Get all comments. Filter by post using `?postId=<id>` |
| `POST` | `/comments` | `verifyToken` | Add a new comment. Emits `new-comment` Socket.io event |
| `DELETE` | `/comments/:id` | `verifyToken` | Delete your own comment, or any comment as an admin. Replies go with it |

---

### 🔔 Notifications

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/notification` | — | Get all announcements |
| `POST` | `/notification` | `verifyToken` + `verifyAdmin` | Create a new announcement. Emits `new-notification` Socket.io event |

---

### 💳 Payments (Stripe)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/create-payment-intent` | `verifyToken` | Creates a Stripe PaymentIntent. The server sets the price. Returns `{ clientSecret }` |

---

### 📊 Platform Stats

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/stats` | `verifyToken` + `verifyAdmin` | Returns `{ totalUsers, totalPosts, totalComments, totalAdmins, totalMembers }` |

---

## ⚡ Real-time Events (Socket.io)

The server emits these events. The hosted demo runs on serverless functions, so its client refreshes by polling instead.

| Event (emitted) | Triggered by | Payload |
|---|---|---|
| `new-post` | `POST /allMsg` | The newly created post object |
| `vote-update` | `PATCH /allMsg/upvote\|downvote/:id` | `{ id, type: "upvote" \| "downvote" }` |
| `new-comment` | `POST /comments` | The newly created comment object |
| `new-notification` | `POST /notification` | The newly created notification object |

---

## ⚙️ Environment Variables

Create a `.env` file in the root of `dialogue-dock-server/` with the following keys:

```env
# Server
PORT=5000

# MongoDB Atlas credentials
DB_USER=your_mongodb_username
DB_PASS=your_mongodb_password

# JWT Secret (use a long random string)
ACCESS_TOKEN_SECRET=your_jwt_secret_key

# Stripe Secret Key
STRIPE_SECRET_KEY=your_stripe_secret_key
```

> ⚠️ **Never commit your `.env` file.** Add it to `.gitignore` and share secrets securely with collaborators via a password manager or secrets vault.

---

## 🚀 Local Setup

### Prerequisites
- **Node.js** v18 or later
- **npm** v9 or later
- A **MongoDB Atlas** cluster (or local MongoDB instance)
- A **Stripe** account for payment testing

### Steps

```bash
# 1. Navigate to the server directory
cd dialogue-dock-server

# 2. Install dependencies
npm install

# 3. Create your environment file
# Copy the template below into a new .env file and fill in your credentials
cp .env.example .env   # or create .env manually

# 4. Start the server
npm start
```

The server will start on **http://localhost:5000** by default.

---

## 📜 Available Scripts

| Command | Description |
|---|---|
| `npm start` | Start the server with `node index.js` |

---

## 🌐 CORS Configuration

The server accepts cross-origin requests from the following origins:

```
http://localhost:5173   (Vite dev server)
http://localhost:5174
http://localhost:3000
https://dialoguedockserver.vercel.app  (Production client)
```

To add additional origins, update the `origin` array in the `cors()` middleware in `index.js`.

---

## ☁️ Deployment (Vercel)

This server is configured for **Vercel Serverless** deployment via `vercel.json`:

```json
{
  "version": 2,
  "builds": [{ "src": "./index.js", "use": "@vercel/node" }],
  "routes": [{ "src": "/(.*)", "dest": "/", "methods": ["GET","POST","PUT","PATCH","DELETE","OPTIONS"] }]
}
```

To deploy:

```bash
# Install Vercel CLI
npm install -g vercel

# Deploy
vercel --prod
```

Set all environment variables from `.env` in your **Vercel project settings → Environment Variables** before deploying.

---

## 🔒 Role System

| Role | Set In DB As | Capabilities |
|---|---|---|
| **Normal User** | *(no role field)* | Browse, post (up to 5), comment, vote |
| **Admin** | `role: "admin"` | All user capabilities + manage users, view reports, post announcements |
| **Super Admin** | `role: "superadmin"` | All admin capabilities + platform stats, manage admins, demote admins |

> The first Super Admin must be set manually in the MongoDB `users` collection by adding `"role": "superadmin"` to the document.

---

## 📄 License

This project is for educational and portfolio purposes.

## Tests

```bash
npm test
```

The tests run the real server with in-memory stand-ins for MongoDB, Stripe and Firebase, and cover sign-in, roles, ownership and membership payments.
