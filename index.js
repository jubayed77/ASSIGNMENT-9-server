import express from "express"
import { MongoClient, ObjectId } from "mongodb"
import "dotenv/config"
import cors from "cors"
import Stripe from "stripe"
import { createRemoteJWKSet, jwtVerify } from "jose"

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)

const app = express()
app.use(express.json())
app.use(cors())

const PORT = process.env.PORT || 8000
const client = new MongoClient(process.env.MONGODB_URI)

// MongoDB কানেকশন
export async function connectToMongoDB() {
  try {
    await client.connect()
    console.log("You successfully connected to mongoDB")
    return client
  } catch (error) {
    console.log("MongoDB connection error:", error)
  }
}

const mongoClient = await connectToMongoDB()
const db = mongoClient.db("mentor-lagbe")

// কালেকশনগুলো
const MentorCollection = db.collection("mentor-tuition-post")
const ApplicationCollection = db.collection("tuition-applications")
const PaymentCollection = db.collection("payments")
const UserCollection = db.collection("user")
const RatingCollection = db.collection("ratings")

const FREE_MENTOR_POST_LIMIT = 16
const FREE_STUDENT_BOOKMARK_LIMIT = 2

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

// ─── JWT Verify Middleware ────────────────────

const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization

  if (!authHeader) {
    return res.status(401).send({ msg: "Unauthorized" })
  }

  const token = authHeader.split(" ")[1]

  if (!token) {
    return res.status(401).send({ msg: "Token not found" })
  }

  try {
    const JWKS = createRemoteJWKSet(
      new URL(`${process.env.CLIENT_URL}/api/auth/jwks`)
    )

    const { payload } = await jwtVerify(token, JWKS)
    req.user = payload
    next()
  } catch (error) {
    return res.status(401).send({ msg: "Invalid or expired token" })
  }
}

// ─── Admin Middleware ────────────────────

const verifyAdmin = async (req, res, next) => {
  const authHeader = req.headers.authorization

  if (!authHeader) {
    return res.status(401).send({ msg: "Unauthorized!" })
  }

  const token = authHeader.split(" ")[1]

  if (!token) {
    return res.status(401).send({ msg: "Unauthorized!" })
  }

  try {
    const JWKS = createRemoteJWKSet(
      new URL(`${process.env.CLIENT_URL}/api/auth/jwks`)
    )

    const { payload } = await jwtVerify(token, JWKS)

    if (payload.role !== "admin") {
      return res.status(403).send({
        msg: "আপনি অ্যাডমিন নন! এই কাজটি করার অনুমতি আপনার নেই।",
      })
    }

    req.user = payload
    next()
  } catch (error) {
    return res.status(401).send({ msg: "Invalid or expired token" })
  }
}

// ─── Application Filter Helper ─────────────────

async function buildApplicationFilter(query) {
  const { mentorEmail, studentEmail, tuitionId, status, mentorId, studentId } = query
  const filter = {}

  if (studentEmail) {
    filter.studentEmail = {
      $regex: `^${escapeRegex(String(studentEmail).trim())}$`,
      $options: "i",
    }
  }
  if (studentId) filter.studentId = String(studentId)
  if (tuitionId) filter.tuitionId = String(tuitionId)
  if (status) filter.status = String(status)

  if (mentorEmail || mentorId) {
    const tuitionFilter = {}
    if (mentorEmail) {
      tuitionFilter.mentorEmail = {
        $regex: `^${escapeRegex(String(mentorEmail).trim())}$`,
        $options: "i",
      }
    }
    if (mentorId) tuitionFilter.mentorId = String(mentorId)

    const mentorTuitions = await MentorCollection.find(tuitionFilter).toArray()
    const ids = mentorTuitions.map((t) => String(t._id))
    filter.tuitionId = { $in: ids }
  }

  return filter
}

// ===================== Users (Admin only) =====================

app.get("/users", verifyAdmin, async (req, res) => {
  const result = await UserCollection.find().toArray()
  res.send(result)
})

app.put("/users/:id", verifyAdmin, async (req, res) => {
  const result = await UserCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: req.body }
  )
  res.send(result)
})

app.delete("/users/:id", verifyAdmin, async (req, res) => {
  const result = await UserCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})

// ===================== Mentor Tuition Posts =====================

// পাবলিক: সব টিউশন
app.get("/mentor-tuition-post", async (req, res) => {
  const result = await MentorCollection.find().toArray()
  res.send(result)
})

// পাবলিক: একটি টিউশন (Details পেজের জন্য)
app.get("/mentor-tuition-post/:id", async (req, res) => {
  const result = await MentorCollection.findOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})

// লগইন লাগবে: নতুন টিউশন পোস্ট
app.post("/mentor-tuition-post", verifyToken, async (req, res) => {
  const mentorEmail =
    req.body.mentorEmail || req.body.tutorEmail || req.user.email

  const user = await UserCollection.findOne({
    email: { $regex: `^${escapeRegex(String(mentorEmail).trim())}$`, $options: "i" },
  })

  const plan = user?.plan || "free"

  if (plan !== "pro") {
    const count = await MentorCollection.countDocuments({
      $or: [
        { mentorEmail: { $regex: `^${escapeRegex(String(mentorEmail).trim())}$`, $options: "i" } },
        { tutorEmail: { $regex: `^${escapeRegex(String(mentorEmail).trim())}$`, $options: "i" } },
      ],
    })

    if (count >= FREE_MENTOR_POST_LIMIT) {
      return res.status(403).send({
        success: false,
        message: `Free plan limit reached (${count}/${FREE_MENTOR_POST_LIMIT}). Upgrade to Pro to post unlimited tuitions.`,
      })
    }
  }

  const data = {
    ...req.body,
    mentorEmail,
    approvalStatus: req.body.approvalStatus || "pending",
    isActive: req.body.isActive ?? true,
    createdAt: req.body.createdAt || new Date().toISOString(),
  }

  const result = await MentorCollection.insertOne(data)
  res.send(result)
})

// লগইন লাগবে: টিউশন আপডেট
app.put("/mentor-tuition-post/:id", verifyToken, async (req, res) => {
  const result = await MentorCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: req.body }
  )
  res.send(result)
})

// লগইন লাগবে: টিউশন ডিলিট
app.delete("/mentor-tuition-post/:id", verifyToken, async (req, res) => {
  const result = await MentorCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})

// ===================== Bookmarks (Logged-in) =====================

app.post("/bookmarks", verifyToken, async (req, res) => {
  const studentEmail = req.body.studentEmail || req.user.email
  const { tuitionId } = req.body

  const user = await UserCollection.findOne({
    email: { $regex: `^${escapeRegex(String(studentEmail).trim())}$`, $options: "i" },
  })

  const plan = user?.plan || "free"
  const existing = Array.isArray(user?.bookmarkedTuitions) ? user.bookmarkedTuitions : []

  if (existing.includes(String(tuitionId))) {
    return res.send({ success: true, message: "Already bookmarked", bookmarks: existing })
  }

  if (plan !== "pro" && existing.length >= FREE_STUDENT_BOOKMARK_LIMIT) {
    return res.status(403).send({
      success: false,
      message: `Free plan limit reached (${existing.length}/${FREE_STUDENT_BOOKMARK_LIMIT}). Upgrade to Pro for unlimited bookmarks.`,
    })
  }

  await UserCollection.updateOne(
    { _id: user._id },
    { $addToSet: { bookmarkedTuitions: String(tuitionId) } }
  )

  res.send({ success: true, message: "Bookmarked successfully" })
})

app.get("/bookmarks", verifyToken, async (req, res) => {
  const studentEmail = req.query.studentEmail || req.user.email

  const user = await UserCollection.findOne({
    email: { $regex: `^${escapeRegex(String(studentEmail).trim())}$`, $options: "i" },
  })

  const ids = (user?.bookmarkedTuitions || [])
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id))

  const tuitions = ids.length
    ? await MentorCollection.find({ _id: { $in: ids } }).toArray()
    : []

  res.send({
    plan: user?.plan || "free",
    limit: user?.plan === "pro" ? null : FREE_STUDENT_BOOKMARK_LIMIT,
    used: (user?.bookmarkedTuitions || []).length,
    isPremium: user?.plan === "pro",
    tuitions,
  })
})

app.delete("/bookmarks", verifyToken, async (req, res) => {
  const studentEmail = req.query.studentEmail || req.body.studentEmail || req.user.email
  const tuitionId = req.query.tuitionId || req.body.tuitionId

  await UserCollection.updateOne(
    { email: { $regex: `^${escapeRegex(String(studentEmail).trim())}$`, $options: "i" } },
    { $pull: { bookmarkedTuitions: String(tuitionId) } }
  )

  res.send({ success: true, message: "Bookmark removed" })
})

// ===================== Applications (Logged-in) =====================

app.post("/tuition-apply", verifyToken, async (req, res) => {
  const data = {
    ...req.body,
    studentEmail: req.body.studentEmail || req.user.email,
    status: "pending",
    createdAt: new Date().toISOString(),
  }
  const result = await ApplicationCollection.insertOne(data)
  res.send(result)
})

// পাবলিক: সব applications (Most Popular count-এর জন্য)
app.get("/tuition-apply", async (req, res) => {
  const filter = await buildApplicationFilter(req.query)
  const result = await ApplicationCollection.find(filter)
    .sort({ createdAt: -1 })
    .toArray()
  res.send(result)
})

app.put("/tuition-apply/:id", verifyToken, async (req, res) => {
  const { status } = req.body
  const result = await ApplicationCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status, updatedAt: new Date().toISOString() } }
  )
  res.send(result)
})

app.delete("/tuition-apply/:id", verifyToken, async (req, res) => {
  const result = await ApplicationCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})

// ---- Compatibility aliases (/applications) ----

app.post("/applications", verifyToken, async (req, res) => {
  const data = {
    ...req.body,
    studentEmail: req.body.studentEmail || req.user.email,
    status: req.body?.status || "pending",
    createdAt: req.body?.createdAt || new Date().toISOString(),
  }
  const result = await ApplicationCollection.insertOne(data)
  res.send(result)
})

app.get("/applications", verifyToken, async (req, res) => {
  const filter = await buildApplicationFilter(req.query)
  const result = await ApplicationCollection.find(filter)
    .sort({ createdAt: -1 })
    .toArray()
  res.send(result)
})

app.put("/applications/:id", verifyToken, async (req, res) => {
  const { status } = req.body
  const result = await ApplicationCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status, updatedAt: new Date().toISOString() } }
  )
  res.send(result)
})

// ===================== Payments =====================

app.post("/payments/checkout-verify", verifyToken, async (req, res) => {
  const { sessionId } = req.body

  if (!sessionId) {
    return res.status(400).send({ success: false, message: "Session ID is required" })
  }

  const session = await stripe.checkout.sessions.retrieve(sessionId)
  const {
    status,
    payment_status,
    customer_email,
    metadata,
    payment_intent,
    amount_total,
    currency,
  } = session

  if (status !== "complete" || payment_status !== "paid") {
    return res.send({ success: false, message: "Payment verification failed" })
  }

  const existingPayment = await PaymentCollection.findOne({ sessionId })
  if (existingPayment) {
    return res.send({ success: false, message: "Payment already verified" })
  }

  if (!metadata?.userId || !ObjectId.isValid(metadata.userId)) {
    return res.status(400).send({ success: false, message: "Invalid userId in metadata" })
  }

  const payment = {
    sessionId,
    stripeSessionId: sessionId,
    status,
    payment_status,
    paymentStatus: payment_status,
    customer_email,
    userEmail: customer_email,
    userId: metadata.userId,
    userRole: metadata.userRole,
    planName: metadata.planType,
    amount: (amount_total ?? 0) / 100,
    currency: currency ?? "usd",
    payment_intent,
    transactionId: payment_intent,
    paidAt: new Date(),
    payment_date: new Date(),
  }

  const result = await PaymentCollection.insertOne(payment)

  const updateResult = await UserCollection.updateOne(
    { _id: new ObjectId(metadata.userId) },
    { $set: { plan: "pro", premium: true } }
  )

  res.send({ success: true, result, updateResult })
})

app.get("/payments/my", verifyToken, async (req, res) => {
  const email = req.query.email || req.user.email

  const payments = await PaymentCollection.find({
    $or: [
      { userEmail: { $regex: `^${escapeRegex(String(email).trim())}$`, $options: "i" } },
      { customer_email: { $regex: `^${escapeRegex(String(email).trim())}$`, $options: "i" } },
    ],
  })
    .sort({ paidAt: -1 })
    .toArray()

  res.send({ success: true, payments })
})

// Admin only: সব পেমেন্ট
app.get("/payments", verifyAdmin, async (req, res) => {
  const payments = await PaymentCollection.find().sort({ paidAt: -1 }).toArray()
  res.send({ success: true, payments })
})

// ===================== Ratings =====================

// পাবলিক: সব ratings বা একটি tuition-এর ratings
app.get("/ratings", async (req, res) => {
  try {
    const tuitionId = String(req.query.tuitionId || "").trim()
    const filter = tuitionId ? { tuitionId } : {}

    const ratings = await RatingCollection.find(filter)
      .sort({ createdAt: -1 })
      .toArray()

    const count = ratings.length
    const avg =
      count > 0
        ? ratings.reduce((sum, item) => sum + (Number(item.rating) || 0), 0) / count
        : 0

    res.send({
      ratings: ratings.map((r) => ({ ...r, _id: r._id?.toString() })),
      avgRating: Number(avg.toFixed(2)),
      count,
    })
  } catch (error) {
    console.log("GET /ratings error:", error)
    res.status(500).send({ error: "Failed to fetch ratings" })
  }
})

// লগইন লাগবে: rating তৈরি/আপডেট
app.post("/ratings", verifyToken, async (req, res) => {
  try {
    const { tuitionId, rating, comment, reviewerName, reviewerEmail, reviewerId } =
      req.body || {}

    const cleanTuitionId = String(tuitionId || "").trim()
    const cleanRating = Number(rating)
    const cleanComment = typeof comment === "string" ? comment.trim() : ""
    const cleanReviewerName =
      typeof reviewerName === "string" ? reviewerName.trim() : "Anonymous"
    const cleanReviewerEmail =
      typeof reviewerEmail === "string" ? reviewerEmail.trim().toLowerCase() : ""

    // reviewerId — body থেকে, না থাকলে টোকেনের sub/email থেকে
    const cleanReviewerId =
      (typeof reviewerId === "string" && reviewerId.trim()) ||
      req.user?.sub ||
      req.user?.email ||
      ""

    if (!cleanTuitionId) {
      return res.status(400).send({ success: false, error: "tuitionId is required" })
    }

    if (!Number.isInteger(cleanRating) || cleanRating < 1 || cleanRating > 5) {
      return res
        .status(400)
        .send({ success: false, error: "rating must be an integer between 1 and 5" })
    }

    if (cleanReviewerId) {
      const existing = await RatingCollection.findOne({
        tuitionId: cleanTuitionId,
        reviewerId: cleanReviewerId,
      })

      if (existing) {
        await RatingCollection.updateOne(
          { _id: existing._id },
          {
            $set: {
              rating: cleanRating,
              comment: cleanComment,
              reviewerName: cleanReviewerName,
              reviewerEmail: cleanReviewerEmail,
              updatedAt: new Date().toISOString(),
            },
          }
        )

        return res.send({ success: true, updated: true })
      }
    }

    const doc = {
      tuitionId: cleanTuitionId,
      rating: cleanRating,
      comment: cleanComment,
      reviewerName: cleanReviewerName,
      reviewerEmail: cleanReviewerEmail,
      reviewerId: cleanReviewerId,
      createdAt: new Date().toISOString(),
    }

    const result = await RatingCollection.insertOne(doc)
    return res.status(201).send({
      success: true,
      updated: false,
      rating: { ...doc, _id: result.insertedId.toString() },
    })
  } catch (error) {
    console.log("POST /ratings error:", error)
    res.status(500).send({ success: false, error: "Failed to save rating" })
  }
})
// GET /stats — পাবলিক (হোম পেজের জন্য)
app.get("/stats", async (req, res) => {
  const users = await UserCollection.find().toArray()
  const tuitions = await MentorCollection.find().toArray()
  const ratings = await RatingCollection.find().toArray()

  const mentors = users.filter((u) => (u.role || "").toLowerCase() === "mentor").length
  const students = users.filter((u) => (u.role || "").toLowerCase() === "student").length

  const avg =
    ratings.length > 0
      ? ratings.reduce((s, r) => s + Number(r.rating || 0), 0) / ratings.length
      : 0

  res.send({
    mentors,
    students,
    tuitions: tuitions.length,
    avgRating: Number(avg.toFixed(1)),
    ratingCount: ratings.length,
  })
})
// ===================== Root =====================

app.get("/", (req, res) => {
  res.send({ message: "Server is running fine" })
})

app.listen(PORT, () => {
  console.log(`Server is running at ${PORT}`)
})