import express from "express"
import { MongoClient, ObjectId } from "mongodb"
import "dotenv/config"
import cors from "cors"
import Stripe from "stripe"

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)

const app = express()
app.use(express.json())
app.use(cors())

const PORT = process.env.PORT || 8000
const client = new MongoClient(process.env.MONGODB_URI)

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
const MentorCollection = db.collection("mentor-tuition-post")
const ApplicationCollection = db.collection("tuition-applications")
const PaymentCollection = db.collection("payments")
const UserCollection = db.collection("user")

const FREE_MENTOR_POST_LIMIT = 16
const FREE_STUDENT_BOOKMARK_LIMIT = 2

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

async function buildApplicationFilter(queryParams) {
  const { mentorEmail, studentEmail, tuitionId, status, mentorId, studentId } = queryParams
  const and = []

  const studentMatch = []
  if (studentEmail) {
    studentMatch.push({
      studentEmail: {
        $regex: `^${escapeRegex(String(studentEmail).trim())}$`,
        $options: "i",
      },
    })
  }
  if (studentId) studentMatch.push({ studentId: String(studentId) })
  if (studentMatch.length === 1) and.push(studentMatch[0])
  if (studentMatch.length > 1) and.push({ $or: studentMatch })

  if (mentorEmail || mentorId) {
    const mentorMatch = []

    if (mentorEmail) {
      const trimmed = String(mentorEmail).trim()
      mentorMatch.push({
        mentorEmail: {
          $regex: `^${escapeRegex(trimmed)}$`,
          $options: "i",
        },
      })
    }
    if (mentorId) {
      mentorMatch.push({ mentorId: String(mentorId) })
    }

    const tuitionOr = []
    if (mentorEmail) {
      tuitionOr.push({
        mentorEmail: {
          $regex: `^${escapeRegex(String(mentorEmail).trim())}$`,
          $options: "i",
        },
      })
    }
    if (mentorId) tuitionOr.push({ mentorId: String(mentorId) })

    if (tuitionOr.length > 0) {
      const mentorTuitions = await MentorCollection.find(
        tuitionOr.length === 1 ? tuitionOr[0] : { $or: tuitionOr }
      ).toArray()

      const ids = mentorTuitions.map((t) => String(t._id))
      if (ids.length > 0) {
        mentorMatch.push({ tuitionId: { $in: ids } })
      }
    }

    if (mentorMatch.length === 1) and.push(mentorMatch[0])
    if (mentorMatch.length > 1) and.push({ $or: mentorMatch })
  }

  if (tuitionId) and.push({ tuitionId: String(tuitionId) })
  if (status) and.push({ status: String(status) })

  return and.length > 0 ? { $and: and } : {}
}

// POST /mentor-tuition-post
app.post("/mentor-tuition-post", async (req, res) => {
  const mentorEmail = req.body.tutorEmail || req.body.mentorEmail || req.body.email

  if (mentorEmail) {
    const user = await UserCollection.findOne({
      email: { $regex: `^${escapeRegex(String(mentorEmail).trim())}$`, $options: "i" },
    })

    const plan = user?.plan || "free"

    if (plan !== "pro") {
      const count = await MentorCollection.countDocuments({
        $or: [
          { tutorEmail: { $regex: `^${escapeRegex(String(mentorEmail).trim())}$`, $options: "i" } },
          { mentorEmail: { $regex: `^${escapeRegex(String(mentorEmail).trim())}$`, $options: "i" } },
        ],
      })

      if (count >= FREE_MENTOR_POST_LIMIT) {
        return res.status(403).send({
          success: false,
          message: `Free plan limit reached (${count}/${FREE_MENTOR_POST_LIMIT}). Upgrade to Pro to post unlimited tuitions.`,
        })
      }
    }
  }

  const data = {
    ...req.body,
    approvalStatus: req.body.approvalStatus || "pending",
    isActive: req.body.isActive ?? true,
    createdAt: req.body.createdAt || new Date().toISOString(),
  }

  const result = await MentorCollection.insertOne(data)
  res.send(result)
})

// GET /mentor-tuition-post
app.get("/mentor-tuition-post", async (req, res) => {
  const result = await MentorCollection.find().toArray()
  res.send(result)
})

// PUT /mentor-tuition-post/:id
app.put("/mentor-tuition-post/:id", async (req, res) => {
  const result = await MentorCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: req.body }
  )
  res.send(result)
})

// DELETE /mentor-tuition-post/:id
app.delete("/mentor-tuition-post/:id", async (req, res) => {
  const result = await MentorCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})

// POST /bookmarks
app.post("/bookmarks", async (req, res) => {
  const { studentEmail, tuitionId } = req.body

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

// GET /bookmarks
app.get("/bookmarks", async (req, res) => {
  const { studentEmail } = req.query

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

// DELETE /bookmarks
app.delete("/bookmarks", async (req, res) => {
  const studentEmail = req.query.studentEmail || req.body.studentEmail
  const tuitionId = req.query.tuitionId || req.body.tuitionId

  await UserCollection.updateOne(
    { email: { $regex: `^${escapeRegex(String(studentEmail).trim())}$`, $options: "i" } },
    { $pull: { bookmarkedTuitions: String(tuitionId) } }
  )

  res.send({ success: true, message: "Bookmark removed" })
})

// GET /users
app.get("/users", async (req, res) => {
  const result = await UserCollection.find().toArray()
  res.send(result)
})

// DELETE /users/:id
app.delete("/users/:id", async (req, res) => {
  const result = await UserCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})

// POST /tuition-apply
app.post("/tuition-apply", async (req, res) => {
  const data = {
    ...req.body,
    status: "pending",
    createdAt: new Date().toISOString(),
  }
  const result = await ApplicationCollection.insertOne(data)
  res.send(result)
})

// GET /tuition-apply
app.get("/tuition-apply", async (req, res) => {
  const filter = await buildApplicationFilter(req.query)
  const result = await ApplicationCollection.find(filter)
    .sort({ createdAt: -1 })
    .toArray()
  res.send(result)
})

// PUT /tuition-apply/:id
app.put("/tuition-apply/:id", async (req, res) => {
  const { status } = req.body
  const result = await ApplicationCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status, updatedAt: new Date().toISOString() } }
  )
  res.send(result)
})

// DELETE /tuition-apply/:id
app.delete("/tuition-apply/:id", async (req, res) => {
  const result = await ApplicationCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})

// Compatibility aliases
app.post("/applications", async (req, res) => {
  const data = {
    ...req.body,
    status: req.body?.status || "pending",
    createdAt: req.body?.createdAt || new Date().toISOString(),
  }
  const result = await ApplicationCollection.insertOne(data)
  res.send(result)
})

app.get("/applications", async (req, res) => {
  const filter = await buildApplicationFilter(req.query)
  const result = await ApplicationCollection.find(filter)
    .sort({ createdAt: -1 })
    .toArray()
  res.send(result)
})

app.put("/applications/:id", async (req, res) => {
  const { status } = req.body
  const result = await ApplicationCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status, updatedAt: new Date().toISOString() } }
  )
  res.send(result)
})

// POST /payments/checkout-verify
app.post("/payments/checkout-verify", async (req, res) => {
  const { sessionId } = req.body

  if (!sessionId) {
    return res.status(400).send({ success: false, message: "Session ID is required" })
  }

  const session = await stripe.checkout.sessions.retrieve(sessionId)
  const { status, payment_status, customer_email, metadata, payment_intent, amount_total, currency } = session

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

  const query = { _id: new ObjectId(metadata.userId) }
  const updatedDoc = { $set: { plan: "pro", premium: true } }

  const updateResult = await UserCollection.updateOne(query, updatedDoc)

  res.send({ success: true, result, updateResult })
})

// GET /payments/my
app.get("/payments/my", async (req, res) => {
  const { email } = req.query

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

// GET /payments
app.get("/payments", async (req, res) => {
  const payments = await PaymentCollection.find().sort({ paidAt: -1 }).toArray()
  res.send({ success: true, payments })
})

// GET /
app.get("/", (req, res) => {
  res.send({ message: "Server is running fine" })
})

app.listen(PORT, () => {
  console.log(`Server is running at ${PORT}`)
})