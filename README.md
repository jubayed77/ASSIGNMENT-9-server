# Mentor Lagbe — Server

REST API server for **Mentor Lagbe**, a tuition mentorship platform that connects students with mentors. Built with Node.js, Express, MongoDB and Stripe for subscription payments.

## Tech Stack

- **Node.js** with ES Modules
- **Express 5** — HTTP framework
- **MongoDB** (via official `mongodb` driver) — database
- **Stripe** — checkout / subscription payments
- **dotenv** — environment variable management
- **cors** — cross-origin requests

## Project Structure

```
mentor_lagbe_server/
├── index.js          # Express app, DB connection and all API routes
├── .env              # Secrets (git-ignored)
├── .gitignore
├── package.json
└── package-lock.json
```

## Getting Started

### Prerequisites

- Node.js v18+
- A MongoDB connection string (e.g. MongoDB Atlas)
- A Stripe account with a secret key

### Installation

```bash
npm install
```

### Environment Variables

Create a `.env` file in the project root:

```env
PORT=8000                # optional, defaults to 8000
MONGODB_URI=your_mongodb_connection_string
STRIPE_SECRET_KEY=sk_test_your_stripe_secret_key
```

> `.env` is listed in `.gitignore` — never commit your secrets.

### Run the Server

```bash
node index.js
```

You should see:

```
You successfully connected to mongoDB
Server is running at 8000
```

## Database

Database name: `mentor-lagbe`

| Collection              | Purpose                                   |
| ----------------------- | ----------------------------------------- |
| `mentor-tuition-post`   | Tuition posts created by mentors          |
| `tuition-applications`  | Student applications to tuition posts     |
| `payments`              | Verified Stripe payments                  |
| `user`                  | Users, plans (`free` / `pro`), bookmarks  |

## Plans & Limits

| Feature            | Free plan            | Pro plan      |
| ------------------ | -------------------- | ------------- |
| Tuition posts      | Max **16**           | Unlimited     |
| Student bookmarks  | Max **2**            | Unlimited     |

A user becomes **Pro** (`plan: "pro"`, `premium: true`) after a successful Stripe checkout verification.

## API Endpoints

Base URL: `http://localhost:8000`

### Health Check

| Method | Endpoint | Description                |
| ------ | -------- | -------------------------- |
| GET    | `/`      | Server status health check |

### Tuition Posts — `/mentor-tuition-post`

| Method | Endpoint                    | Description                                             |
| ------ | --------------------------- | ------------------------------------------------------- |
| POST   | `/mentor-tuition-post`      | Create a tuition post (enforces free-plan post limit)    |
| GET    | `/mentor-tuition-post`      | Get all tuition posts                                    |
| PUT    | `/mentor-tuition-post/:id`  | Update a tuition post by ID                              |
| DELETE | `/mentor-tuition-post/:id`  | Delete a tuition post by ID                              |

### Bookmarks — `/bookmarks`

| Method | Endpoint     | Description                                                        |
| ------ | ------------ | ------------------------------------------------------------------ |
| POST   | `/bookmarks` | Bookmark a tuition (`studentEmail`, `tuitionId`), enforces limits   |
| GET    | `/bookmarks` | Get a student's bookmarked tuitions (`?studentEmail=`)             |
| DELETE | `/bookmarks` | Remove a bookmark (`studentEmail` + `tuitionId` via query or body)  |

`GET /bookmarks` also returns the user's plan, usage, and limit info:

```json
{
  "plan": "free",
  "limit": 2,
  "used": 1,
  "isPremium": false,
  "tuitions": []
}
```

### Users — `/users`

| Method | Endpoint     | Description            |
| ------ | ------------ | ---------------------- |
| GET    | `/users`     | Get all users          |
| DELETE | `/users/:id` | Delete a user by ID    |

### Tuition Applications — `/tuition-apply`

| Method | Endpoint               | Description                                    |
| ------ | ---------------------- | ---------------------------------------------- |
| POST   | `/tuition-apply`       | Apply for a tuition (status set to `pending`)   |
| GET    | `/tuition-apply`       | Get applications with filters, newest first     |
| PUT    | `/tuition-apply/:id`   | Update an application status                   |
| DELETE | `/tuition-apply/:id`   | Delete an application                          |

**Supported query filters for `GET /tuition-apply`:**

- `studentEmail`, `studentId`
- `mentorEmail`, `mentorId` (also matches applications on the mentor's tuition posts)
- `tuitionId`
- `status` (e.g. `pending`, `accepted`, `rejected`)

#### Compatibility Aliases

| Method | Endpoint                | Description                          |
| ------ | ----------------------- | ------------------------------------ |
| POST   | `/applications`         | Alias of `POST /tuition-apply`       |
| GET    | `/applications`         | Alias of `GET /tuition-apply`        |
| PUT    | `/applications/:id`     | Alias of `PUT /tuition-apply/:id`    |

### Payments — `/payments`

| Method | Endpoint                      | Description                                                     |
| ------ | ----------------------------- | --------------------------------------------------------------- |
| POST   | `/payments/checkout-verify`   | Verify a Stripe Checkout session, record payment, upgrade user   |
| GET    | `/payments/my?email=`         | Get payments for a specific user                                 |
| GET    | `/payments`                   | Get all payments (newest first)                                  |

#### `POST /payments/checkout-verify`

Request body:

```json
{ "sessionId": "cs_test_..." }
```

Behavior:

1. Retrieves the session from Stripe and checks it is `complete` and `paid`.
2. Rejects duplicate verifications of the same session.
3. Inserts a payment document into `payments`.
4. Upgrades the user (`metadata.userId`) to `plan: "pro"`.

## Example Requests

```bash
# Create a tuition post
curl -X POST http://localhost:8000/mentor-tuition-post \
  -H "Content-Type: application/json" \
  -d '{"tutorEmail":"mentor@example.com","subject":"Mathematics","class":"SSC"}'

# Get all tuition posts
curl http://localhost:8000/mentor-tuition-post

# Fetch a mentor's pending applications
curl "http://localhost:8000/tuition-apply?mentorEmail=mentor@example.com&status=pending"

# Verify a Stripe checkout session
curl -X POST http://localhost:8000/payments/checkout-verify \
  -H "Content-Type: application/json" \
  -d '{"sessionId":"cs_test_..."}'
```

## License

ISC
