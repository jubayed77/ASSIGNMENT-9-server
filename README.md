# Mentor Lagbe — Server

Backend REST API for **Mentor Lagbe**, a tuition/mentorship platform where students can discover tuition posts, apply to mentors, bookmark opportunities, and upgrade to a Pro plan. Mentors can publish tuition posts (with admin moderation), manage applications, and build credibility through ratings.

## Live API

- **Production:** `https://<your-deployment-domain>`
- **Local:** `http://localhost:8000`

> The server allows CORS requests from `https://mentorlagbe-ten.vercel.app` and `http://localhost:3000`.

## Features

- **Tuition post management** — create, update, delete, and browse tuition posts.
- **Admin moderation workflow** — tuition posts are created as `pending` and can be approved/rejected by admins.
- **Role-aware application flow** — students apply to tuitions; mentors/students see relevant applications based on their role.
- **Bookmark system** — students can save tuition posts with plan-based limits.
- **Stripe payment verification** — verifies Checkout sessions and upgrades users to Pro.
- **Ratings & reviews** — authenticated users can rate a tuition (1–5) and leave a comment.
- **Public stats endpoint** — aggregated platform stats for landing/dashboard pages.
- **JWT authentication** — protected routes verify Bearer tokens using JWKS from the client auth provider.

## Tech Stack

- **Runtime:** Node.js (ES Modules)
- **Framework:** Express 5
- **Database:** MongoDB (official `mongodb` driver)
- **Payments:** Stripe
- **Auth:** `jose` (JWT verification via remote JWKS)
- **Other:** `dotenv`, `cors`

## Project Structure

```text
mentor_lagbe_server/
├── index.js          # App setup, DB connection, middleware, and API routes
├── package.json
├── package-lock.json
├── .env              # Environment variables (not committed)
└── .gitignore
```

## Getting Started

### Prerequisites

- Node.js 18+ (recommended)
- A MongoDB database/cluster (e.g. MongoDB Atlas)
- A Stripe secret key
- A client app that exposes JWKS at `${CLIENT_URL}/api/auth/jwks`

### 1) Install dependencies

```bash
npm install
```

### 2) Configure environment variables

Create a `.env` file in the project root:

```env
PORT=8000
MONGODB_URI=your_mongodb_connection_string
STRIPE_SECRET_KEY=your_stripe_secret_key
CLIENT_URL=https://your-client-app-url
```

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | No | Port for the server (defaults to `8000`) |
| `MONGODB_URI` | Yes | MongoDB connection string |
| `STRIPE_SECRET_KEY` | Yes | Stripe secret key used for checkout verification |
| `CLIENT_URL` | Yes | Base URL of the client app (used to fetch JWKS for JWT verification) |

### 3) Run the server

This project exports the Express app (`export default app`) and connects to MongoDB on startup. You can run it locally in either of these ways:

```bash
# Option A: run with Node (starts DB connection; use a platform/tooling that serves the exported app)
node index.js

# Option B: recommended for local development if you use Vercel-style setup
npx vercel dev
```

On successful startup, you should see:

```text
You successfully connected to mongoDB
```

## Authentication & Authorization

Protected endpoints expect a Bearer token:

```http
Authorization: Bearer <jwt_token>
```

- **`verifyToken`**: validates the JWT using JWKS from `${CLIENT_URL}/api/auth/jwks`.
- **`verifyAdmin`**: validates the JWT and requires `role: "admin"`.

Some endpoints also enforce ownership checks (for example, mentors can only update/delete their own tuition posts unless they are admins).

## Database

**Database name:** `mentor-lagbe`

| Collection | Purpose |
| --- | --- |
| `user` | User profiles, roles, plan info, bookmarks |
| `mentor-tuition-post` | Tuition posts created by mentors |
| `tuition-applications` | Student applications to tuition posts |
| `payments` | Verified Stripe payment records |
| `ratings` | Tuition ratings and comments |

## Plans & Limits

| Feature | Free | Pro |
| --- | --- | --- |
| Mentor tuition posts | Up to **2** posts | Unlimited |
| Student bookmarks | Up to **2** bookmarks | Unlimited |

A user is upgraded to Pro (`plan: "pro"`, `premium: true`) after successful Stripe checkout verification.

## API Reference

Base URL: `http://localhost:8000`

### Health Check

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| GET | `/` | No | Server health check |

### Public Stats

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| GET | `/stats` | No | Returns platform stats (mentors, students, tuitions, ratings, applications) |

**Example response:**

```json
{
  "mentors": 10,
  "students": 25,
  "tuitions": 18,
  "avgRating": 4.8,
  "ratingCount": 42,
  "applications": 73
}
```

### Tuition Posts (`/mentor-tuition-post`)

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| GET | `/mentor-tuition-post` | No | Get approved & active tuition posts (includes `applicationCount`) |
| GET | `/mentor-tuition-post/:id` | No | Get a tuition post by ID |
| POST | `/mentor-tuition-post` | Yes | Create a tuition post (validated; created as `pending`) |
| PUT | `/mentor-tuition-post/:id` | Yes | Update a tuition post (owner or admin) |
| DELETE | `/mentor-tuition-post/:id` | Yes | Delete a tuition post (owner or admin) |
| GET | `/mentor-tuition-post/my` | Yes | Get logged-in mentor's own posts (`?status=pending|approved|rejected|all`) |
| GET | `/mentor-tuition-post/my/stats` | Yes | Get logged-in mentor's post counts by status |
| GET | `/mentor-tuition-post/admin/all` | Admin | Get all tuition posts |
| GET | `/mentor-tuition-post/admin/by-status?status=pending` | Admin | Get posts by approval status (`pending`, `approved`, `rejected`) |
| GET | `/mentor-tuition-post/admin/stats` | Admin | Get moderation counts by status |
| PATCH | `/mentor-tuition-post/:id/approval` | Admin | Update approval status of a tuition post |

#### Create tuition post (body example)

```json
{
  "title": "HSC Mathematics Tutor Needed",
  "subject": "Mathematics",
  "classLevel": "HSC",
  "mode": "Offline",
  "tuitionType": "Group batch",
  "location": "Dhaka",
  "maxStudents": 10,
  "monthlyFee": 5000,
  "daysPerWeek": 3,
  "classDays": ["Sat", "Mon", "Wed"],
  "startTime": "4:00 PM",
  "endTime": "5:30 PM",
  "description": "Weekly HSC math tuition for small batches.",
  "image": "https://example.com/banner.jpg",
  "category": "Science",
  "mentorId": "user_123",
  "mentorName": "John Doe",
  "mentorEmail": "mentor@gmail.com"
}
```

**Notes:**
- `title` must be at least 5 characters.
- `monthlyFee` must be at least `500`.
- At least one `classDays` item is required.
- `mentorEmail` is taken from the verified JWT token (client value is not trusted for ownership).
- New posts are saved with `approvalStatus: "pending"` and `isActive: true`.
- Free mentors can create up to 2 posts.
- Saved tuition fields include: `title`, `subject`, `classLevel`, `mode`, `tuitionType`, `location`, `maxStudents`, `monthlyFee`, `daysPerWeek`, `classDays`, `startTime`, `endTime`, `description`, `image`, `category`, `mentorId`, `mentorName`, `mentorEmail`, `tutorEmail`, `approvalStatus`, `isActive`, `createdAt`.

#### Approve/reject a tuition post (admin)

```json
{
  "approvalStatus": "approved"
}
```

Allowed values: `pending`, `approved`, `rejected`.

### Bookmarks (`/bookmarks`)

> All bookmark endpoints require authentication. The student is identified from the JWT token.

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| POST | `/bookmarks` | Yes | Bookmark a tuition (`{ "tuitionId": "..." }`) |
| GET | `/bookmarks` | Yes | Get bookmarked tuitions + plan/usage info |
| DELETE | `/bookmarks` | Yes | Remove a bookmark (`?tuitionId=...` or JSON body) |

**GET `/bookmarks` response example:**

```json
{
  "plan": "free",
  "limit": 2,
  "used": 1,
  "isPremium": false,
  "tuitions": []
}
```

### Applications (`/tuition-apply`)

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| POST | `/tuition-apply` | Yes | Apply to a tuition (creates a `pending` application) |
| GET | `/tuition-apply` | Yes | Get applications (role-aware; supports filters) |
| GET | `/tuition-apply/counts` | No | Get application counts grouped by `tuitionId` |
| PUT | `/tuition-apply/:id` | Yes | Update application status |
| DELETE | `/tuition-apply/:id` | Yes | Delete an application |

**Supported query filters for `GET /tuition-apply`:**
- `studentEmail`, `studentId`
- `mentorEmail`, `mentorId` (also resolves applications for the mentor's tuition posts)
- `tuitionId`
- `status` (e.g. `pending`, `accepted`, `rejected`)

> The server applies role-aware filtering based on the authenticated user (mentor/student) to prevent cross-role data leakage.

#### Compatibility aliases

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| POST | `/applications` | Yes | Alias of `POST /tuition-apply` |
| GET | `/applications` | Yes | Alias of `GET /tuition-apply` |
| PUT | `/applications/:id` | Yes | Alias of `PUT /tuition-apply/:id` |

### Payments (`/payments`)

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| POST | `/payments/checkout-verify` | Yes | Verify Stripe Checkout session, store payment, upgrade user to Pro |
| GET | `/payments/my` | Yes | Get the logged-in user's payments |
| GET | `/payments` | Admin | Get all payments (newest first) |

#### Verify checkout session

**Request body:**

```json
{
  "sessionId": "cs_test_..."
}
```

**Verification flow:**
1. Retrieves the session from Stripe.
2. Confirms `status === "complete"` and `payment_status === "paid"`.
3. Rejects duplicate session verification.
4. Confirms the payment belongs to the logged-in user.
5. Saves a payment record in `payments`.
6. Upgrades the user (`metadata.userId`) to `plan: "pro"` and `premium: true`.

### Ratings (`/ratings`)

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| GET | `/ratings?tuitionId=<id>` | Yes | Get ratings for a tuition (or all ratings if omitted) |
| POST | `/ratings` | Yes | Create/update a rating for a tuition |

**POST `/ratings` body example:**

```json
{
  "tuitionId": "65f...",
  "rating": 5,
  "comment": "Great mentor and well organized tuition post.",
  "reviewerName": "John Doe"
}
```

**Notes:**
- `rating` must be an integer from `1` to `5`.
- `comment` max length is `1000` characters.
- If the same reviewer submits again for the same tuition, the rating is updated.

### Users (`/users`) — Admin only

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| GET | `/users` | Admin | Get all users |
| PUT | `/users/:id` | Admin | Update a user by ID |
| DELETE | `/users/:id` | Admin | Delete a user by ID |

## Common Response & Error Notes

- Validation failures return `400` with `{ "success": false, "message": "..." }`.
- Unauthorized requests return `401`.
- Forbidden actions return `403`.
- Missing resources return `404`.
- Unhandled server errors return `500` with a generic internal server error message.

## Example Requests

```bash
# Health check
curl http://localhost:8000/

# Get approved tuition posts (public)
curl http://localhost:8000/mentor-tuition-post

# Get platform stats
curl http://localhost:8000/stats

# Create a tuition post (requires token)
curl -X POST http://localhost:8000/mentor-tuition-post \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -d '{
    "title": "Physics Tutor for Class 9",
    "subject": "Physics",
    "classLevel": "Class 9",
    "monthlyFee": 3000,
    "classDays": ["Sun", "Tue"]
  }'

# Fetch my applications (role-aware)
curl http://localhost:8000/tuition-apply \
  -H "Authorization: Bearer <JWT_TOKEN>"

# Verify Stripe checkout session
curl -X POST http://localhost:8000/payments/checkout-verify \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -d '{"sessionId":"cs_test_..."}'
```

## Deployment Notes

- The app exports the Express instance (`export default app`), which makes it compatible with serverless-style deployments.
- CORS is currently configured for:
  - `https://mentorlagbe-ten.vercel.app`
  - `http://localhost:3000`
- If you deploy the client to a new domain, update the CORS `origin` list in `index.js`.

## License

ISC
