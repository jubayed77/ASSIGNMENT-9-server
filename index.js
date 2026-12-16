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

// ফ্রি প্ল্যানের লিমিট
const FREE_MENTOR_POST_LIMIT = 16
const FREE_STUDENT_BOOKMARK_LIMIT = 2

// regex special character এস্কেপ করার হেল্পার
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}


import { createRemoteJWKSet, jwtVerify } from "jose"

// ---------------- General Token Verify Middleware ----------------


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

    console.log(payload)
    req.user = payload  // ❗ এটা যোগ করতে হবে
    next()
  } catch (error) {
    return res.status(401).send({ msg: "Invalid or expired token" })
  }
}
























// অ্যাপ্লিকেশন খোঁজার জন্য ফিল্টার বানানোর হেল্পার (সিম্পল)
async function buildApplicationFilter(query) {
  const { mentorEmail, studentEmail, tuitionId, status, mentorId, studentId } = query
  const filter = {}

  // ১. স্টুডেন্ট ফিল্টার
  if (studentEmail) {
    filter.studentEmail = {
      $regex: `^${escapeRegex(String(studentEmail).trim())}$`,
      $options: "i",
    }
  }
  if (studentId) filter.studentId = String(studentId)

  // ২. tuitionId ও status
  if (tuitionId) filter.tuitionId = String(tuitionId)
  if (status) filter.status = String(status)

  // ৩. মেন্টর ফিল্টার — মেন্টরের সব টিউশন বের করে সেগুলোর অ্যাপ্লিকেশন দেখাও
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

// ===================== Users =====================

// GET /users
app.get("/users", async (req, res) => {
  const result = await UserCollection.find().toArray()
  res.send(result)
})

// PUT /users/:id — admin role আপডেট
app.put("/users/:id", async (req, res) => {
  const result = await UserCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: req.body }
  )
  res.send(result)
})

// DELETE /users/:id
app.delete("/users/:id", async (req, res) => {
  const result = await UserCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})

// ===================== Mentor Tuition Posts =====================

// POST /mentor-tuition-post
app.post("/mentor-tuition-post", async (req, res) => {
  const mentorEmail = req.body.mentorEmail || req.body.tutorEmail || req.body.email

  if (mentorEmail) {
    // ইউজারের প্ল্যান চেক
    const user = await UserCollection.findOne({
      email: { $regex: `^${escapeRegex(String(mentorEmail).trim())}$`, $options: "i" },
    })

    const plan = user?.plan || "free"

    // ফ্রি প্ল্যানের লিমিট চেক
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

// GET /mentor-tuition-post — সব টিউশন
app.get("/mentor-tuition-post", async (req, res) => {
  const result = await MentorCollection.find().toArray()
  res.send(result)
})

// GET /mentor-tuition-post/:id — একটি টিউশন (Details পেজের জন্য)
app.get("/mentor-tuition-post/:id", async (req, res) => {
  const result = await MentorCollection.findOne({
    _id: new ObjectId(req.params.id),
  })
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

// ===================== Bookmarks =====================

// POST /bookmarks
app.post("/bookmarks", async (req, res) => {
  const { studentEmail, tuitionId } = req.body

  const user = await UserCollection.findOne({
    email: { $regex: `^${escapeRegex(String(studentEmail).trim())}$`, $options: "i" },
  })

  const plan = user?.plan || "free"
  const existing = Array.isArray(user?.bookmarkedTuitions) ? user.bookmarkedTuitions : []

  // আগে থেকেই বুকমার্ক করা আছে?
  if (existing.includes(String(tuitionId))) {
    return res.send({ success: true, message: "Already bookmarked", bookmarks: existing })
  }

  // ফ্রি স্টুডেন্টের লিমিট চেক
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

// GET /bookmarks?studentEmail=...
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

// DELETE /bookmarks?studentEmail=...&tuitionId=...
app.delete("/bookmarks", async (req, res) => {
  const studentEmail = req.query.studentEmail || req.body.studentEmail
  const tuitionId = req.query.tuitionId || req.body.tuitionId

  await UserCollection.updateOne(
    { email: { $regex: `^${escapeRegex(String(studentEmail).trim())}$`, $options: "i" } },
    { $pull: { bookmarkedTuitions: String(tuitionId) } }
  )

  res.send({ success: true, message: "Bookmark removed" })
})

// ===================== Applications =====================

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

// PUT /tuition-apply/:id — status আপডেট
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

// ---- Compatibility aliases (/applications) ----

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

// ===================== Payments =====================

// POST /payments/checkout-verify
app.post("/payments/checkout-verify", async (req, res) => {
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

  // ১. পেমেন্ট সফল কি না
  if (status !== "complete" || payment_status !== "paid") {
    return res.send({ success: false, message: "Payment verification failed" })
  }

  // ২. আগে ভেরিফাই হয়েছে কি না
  const existingPayment = await PaymentCollection.findOne({ sessionId })
  if (existingPayment) {
    return res.send({ success: false, message: "Payment already verified" })
  }

  // ৩. metadata.userId ঠিক আছে কি না
  if (!metadata?.userId || !ObjectId.isValid(metadata.userId)) {
    return res.status(400).send({ success: false, message: "Invalid userId in metadata" })
  }

  // ৪. পেমেন্ট রেকর্ড বানাও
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

  // ৫. ইউজারকে Pro বানাও
  const updateResult = await UserCollection.updateOne(
    { _id: new ObjectId(metadata.userId) },
    { $set: { plan: "pro", premium: true } }
  )

  res.send({ success: true, result, updateResult })
})

// GET /payments/my?email=...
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

// GET /payments — admin সব দেখবে
app.get("/payments", async (req, res) => {
  const payments = await PaymentCollection.find().sort({ paidAt: -1 }).toArray()
  res.send({ success: true, payments })
})

// ===================== Root =====================

app.get("/", (req, res) => {
  res.send({ message: "Server is running fine" })
})

app.listen(PORT, () => {
  console.log(`Server is running at ${PORT}`)
})