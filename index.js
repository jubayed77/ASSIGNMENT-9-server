import express from "express"
import { MongoClient, ObjectId } from "mongodb"
import "dotenv/config"
import cors from "cors"
import Stripe from "stripe"
import { createRemoteJWKSet, jwtVerify } from "jose"

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)

const app = express()

const corsOptions = {
  origin: [
    "https://mentorlagbe-ten.vercel.app",
    "http://localhost:3000",
  ],
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
}

app.use(cors(corsOptions))
app.use(express.json())

const PORT = process.env.PORT || 8000
const client = new MongoClient(process.env.MONGODB_URI)


// ------------------------------------------------------------
// Database connection
// ------------------------------------------------------------
export async function connectToMongoDB() {
  try {
    await client.connect()
    console.log("You successfully connected to mongoDB")
    return client
  } catch (error) {
    console.log("MongoDB connection error:", error)
    throw error
  }
}

const mongoClient = await connectToMongoDB()
const db = mongoClient.db("mentor-lagbe")

const MentorCollection = db.collection("mentor-tuition-post")
const ApplicationCollection = db.collection("tuition-applications")
const PaymentCollection = db.collection("payments")
const UserCollection = db.collection("user")
const RatingCollection = db.collection("ratings")


// ------------------------------------------------------------
// Constants
// ------------------------------------------------------------
const FREE_MENTOR_POST_LIMIT = 2
const FREE_STUDENT_BOOKMARK_LIMIT = 2


// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function isValidId(id) {
  return typeof id === "string" && ObjectId.isValid(id)
}

function cleanUpdateBody(body) {
  if (!body || typeof body !== "object") return {}
  const copy = { ...body }
  delete copy._id
  return copy
}

function badRequest(res, message) {
  return res.status(400).send({ success: false, message })
}

function notFound(res, message = "Not found") {
  return res.status(404).send({ success: false, message })
}

function forbidden(res, message = "Not allowed") {
  return res.status(403).send({ success: false, message })
}


// ------------------------------------------------------------
// Auth middleware
// ------------------------------------------------------------
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization

  if (!authHeader) {
    return res.status(401).send({
      success: false,
      message: "Unauthorized",
    })
  }

  const token = authHeader.split(" ")[1]

  if (!token) {
    return res.status(401).send({
      success: false,
      message: "Token not found",
    })
  }

  try {
    const JWKS = createRemoteJWKSet(
      new URL(`${process.env.CLIENT_URL}/api/auth/jwks`)
    )

    const { payload } = await jwtVerify(token, JWKS)

    req.user = payload
    next()
  } catch (error) {
    return res.status(401).send({
      success: false,
      message: "Invalid or expired token",
    })
  }
}

const verifyAdmin = async (req, res, next) => {
  const authHeader = req.headers.authorization

  if (!authHeader) {
    return res.status(401).send({
      success: false,
      message: "Unauthorized!",
    })
  }

  const token = authHeader.split(" ")[1]

  if (!token) {
    return res.status(401).send({
      success: false,
      message: "Unauthorized!",
    })
  }

  try {
    const JWKS = createRemoteJWKSet(
      new URL(`${process.env.CLIENT_URL}/api/auth/jwks`)
    )

    const { payload } = await jwtVerify(token, JWKS)

    if (payload.role !== "admin") {
      return res.status(403).send({
        success: false,
        message: "আপনি অ্যাডমিন নন! এই কাজটি করার অনুমতি আপনার নেই।",
      })
    }

    req.user = payload
    next()
  } catch (error) {
    return res.status(401).send({
      success: false,
      message: "Invalid or expired token",
    })
  }
}


// ------------------------------------------------------------
// Application filter builder
// ------------------------------------------------------------
async function buildApplicationFilter(query) {
  const {
    mentorEmail,
    studentEmail,
    tuitionId,
    status,
    mentorId,
    studentId,
  } = query

  const filter = {}

  if (studentEmail) {
    filter.studentEmail = {
      $regex: `^${escapeRegex(String(studentEmail).trim())}$`,
      $options: "i",
    }
  }

  if (studentId) filter.studentId = String(studentId)
  if (status) filter.status = String(status)

  let directTuitionId = null
  if (tuitionId) {
    directTuitionId = String(tuitionId)
  }

  if (mentorEmail || mentorId) {
    const tuitionFilter = {}

    if (mentorEmail) {
      tuitionFilter.mentorEmail = {
        $regex: `^${escapeRegex(String(mentorEmail).trim())}$`,
        $options: "i",
      }
    }

    if (mentorId) {
      tuitionFilter.mentorId = String(mentorId)
    }

    const mentorTuitions = await MentorCollection.find(tuitionFilter).toArray()
    const mentorTuitionIds = mentorTuitions.map((t) => String(t._id))

    if (directTuitionId) {
      filter.tuitionId = {
        $in: mentorTuitionIds.includes(directTuitionId)
          ? [directTuitionId]
          : [],
      }
    } else {
      filter.tuitionId = { $in: mentorTuitionIds }
    }
  } else if (directTuitionId) {
    filter.tuitionId = directTuitionId
  }

  return filter
}


// ------------------------------------------------------------
// Role-aware query builder
// ------------------------------------------------------------
async function buildRoleAwareFilter(req) {
  const role = String(req.user.role || "").toLowerCase()
  const userEmail = req.user.email

  const query = { ...req.query }

  if (role === "mentor") {
    if (!query.mentorEmail && !query.mentorId) {
      query.mentorEmail = userEmail
    }
    delete query.studentEmail
  } else {
    query.studentEmail = userEmail
  }

  console.log("[buildRoleAwareFilter] role:", role)
  console.log("[buildRoleAwareFilter] query:", query)

  const filter = await buildApplicationFilter(query)

  console.log("[buildRoleAwareFilter] filter:", JSON.stringify(filter))

  return filter
}


// ------------------------------------------------------------
// USERS (admin only)
// ------------------------------------------------------------
app.get("/users", verifyAdmin, async (req, res) => {
  const result = await UserCollection.find().toArray()
  res.send(result)
})

app.put("/users/:id", verifyAdmin, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid user id")
  }

  const result = await UserCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: cleanUpdateBody(req.body) }
  )

  res.send(result)
})

app.delete("/users/:id", verifyAdmin, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid user id")
  }

  const result = await UserCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })

  res.send(result)
})


// ------------------------------------------------------------
// TUITION POSTS
// ------------------------------------------------------------

// PUBLIC — approved+active tuitions with applicationCount
app.get("/mentor-tuition-post", async (req, res) => {
  try {
    const result = await MentorCollection.aggregate([
      {
        $match: {
          approvalStatus: "approved",
          isActive: true,
        },
      },
      {
        $lookup: {
          from: "tuition-applications",
          let: { tid: { $toString: "$_id" } },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$tuitionId", "$$tid"] },
              },
            },
            { $count: "count" },
          ],
          as: "applicationStats",
        },
      },
      {
        $addFields: {
          applicationCount: {
            $ifNull: [
              { $arrayElemAt: ["$applicationStats.count", 0] },
              0,
            ],
          },
        },
      },
      { $project: { applicationStats: 0 } },
      { $sort: { applicationCount: -1, createdAt: -1 } },
    ]).toArray()

    res.send(result)
  } catch (error) {
    console.log("GET /mentor-tuition-post error:", error)
    res.status(500).send({
      success: false,
      message: "Failed to fetch tuitions",
    })
  }
})

app.get("/mentor-tuition-post/admin/all", verifyAdmin, async (req, res) => {
  const result = await MentorCollection.find().toArray()
  res.send(result)
})


// ------------------------------------------------------------
// ADMIN MODERATION ROUTES
// ⚠️ MUST stay BEFORE /mentor-tuition-post/:id
// ------------------------------------------------------------

app.get("/mentor-tuition-post/admin/by-status", verifyAdmin, async (req, res) => {
  try {
    const status = String(req.query.status || "").trim()

    if (!["pending", "approved", "rejected"].includes(status)) {
      return res.status(400).send({
        success: false,
        message: "status must be pending | approved | rejected",
      })
    }

    const result = await MentorCollection.find({
      approvalStatus: status,
    })
      .sort({ createdAt: -1 })
      .toArray()

    res.send(result)
  } catch (error) {
    console.log("GET /mentor-tuition-post/admin/by-status error:", error)
    res.status(500).send({
      success: false,
      message: "Failed to fetch tuitions",
    })
  }
})

app.patch("/mentor-tuition-post/:id/approval", verifyAdmin, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return badRequest(res, "Invalid tuition id")
    }

    const { approvalStatus } = req.body || {}

    if (!["pending", "approved", "rejected"].includes(approvalStatus)) {
      return badRequest(
        res,
        "approvalStatus must be 'pending', 'approved' or 'rejected'"
      )
    }

    const now = new Date().toISOString()

    const update = {
      approvalStatus,
      updatedAt: now,
    }

    if (approvalStatus === "approved") {
      update.approvedAt = now
      update.approvedBy = req.user.email || ""
      update.rejectedAt = null
      update.rejectedBy = null
    } else if (approvalStatus === "rejected") {
      update.rejectedAt = now
      update.rejectedBy = req.user.email || ""
      update.approvedAt = null
      update.approvedBy = null
    } else {
      update.approvedAt = null
      update.approvedBy = null
      update.rejectedAt = null
      update.rejectedBy = null
    }

    const result = await MentorCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: update }
    )

    if (result.matchedCount === 0) {
      return notFound(res, "Tuition not found")
    }

    res.send({
      success: true,
      modifiedCount: result.modifiedCount,
      approvalStatus,
    })
  } catch (error) {
    console.log("PATCH /mentor-tuition-post/:id/approval error:", error)
    res.status(500).send({
      success: false,
      message: "Failed to update approval status",
    })
  }
})

app.get("/mentor-tuition-post/admin/stats", verifyAdmin, async (req, res) => {
  try {
    const [pending, approved, rejected] = await Promise.all([
      MentorCollection.countDocuments({ approvalStatus: "pending" }),
      MentorCollection.countDocuments({ approvalStatus: "approved" }),
      MentorCollection.countDocuments({ approvalStatus: "rejected" }),
    ])

    res.send({ pending, approved, rejected })
  } catch (error) {
    console.log("GET /mentor-tuition-post/admin/stats error:", error)
    res.status(500).send({
      success: false,
      message: "Failed to fetch stats",
    })
  }
})

// ------------------------------------------------------------
// ✅ NEW — MENTOR OWN TUITIONS ROUTES
// ⚠️ MUST stay BEFORE /mentor-tuition-post/:id
// ------------------------------------------------------------

// A) Mentor's own tuitions (optional ?status=pending|approved|rejected|cancelled)
app.get("/mentor-tuition-post/my", verifyToken, async (req, res) => {
  try {
    const email = String(req.user.email || "").trim()
    if (!email) {
      return badRequest(res, "Mentor email missing in token")
    }

    const emailRegex = {
      $regex: `^${escapeRegex(email)}$`,
      $options: "i",
    }

    const filter = {
      $or: [
        { mentorEmail: emailRegex },
        { tutorEmail: emailRegex },
      ],
    }

    let status = String(req.query.status || "").trim().toLowerCase()

    // Support "cancelled"/"canceled" as alias for "rejected"
    if (status === "cancelled" || status === "canceled") {
      status = "rejected"
    }

    if (status && status !== "all") {
      if (!["pending", "approved", "rejected"].includes(status)) {
        return badRequest(res, "status must be pending | approved | rejected | all")
      }
      filter.approvalStatus = status
    }

    const result = await MentorCollection.find(filter)
      .sort({ createdAt: -1 })
      .toArray()

    res.send(result)
  } catch (error) {
    console.log("GET /mentor-tuition-post/my error:", error)
    res.status(500).send({
      success: false,
      message: "Failed to fetch your tuitions",
    })
  }
})

// B) Mentor's own tuition counts by status
app.get("/mentor-tuition-post/my/stats", verifyToken, async (req, res) => {
  try {
    const email = String(req.user.email || "").trim()
    if (!email) {
      return badRequest(res, "Mentor email missing in token")
    }

    const emailRegex = {
      $regex: `^${escapeRegex(email)}$`,
      $options: "i",
    }

    const baseFilter = {
      $or: [
        { mentorEmail: emailRegex },
        { tutorEmail: emailRegex },
      ],
    }

    const [pending, approved, rejected, total] = await Promise.all([
      MentorCollection.countDocuments({ ...baseFilter, approvalStatus: "pending" }),
      MentorCollection.countDocuments({ ...baseFilter, approvalStatus: "approved" }),
      MentorCollection.countDocuments({ ...baseFilter, approvalStatus: "rejected" }),
      MentorCollection.countDocuments(baseFilter),
    ])

    res.send({ pending, approved, rejected, total })
  } catch (error) {
    console.log("GET /mentor-tuition-post/my/stats error:", error)
    res.status(500).send({
      success: false,
      message: "Failed to fetch your tuition stats",
    })
  }
})

// ------------------------------------------------------------
// ⚠️ End of static routes — dynamic :id route comes next
// ------------------------------------------------------------


app.get("/mentor-tuition-post/:id", async (req, res) => {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid tuition id")
  }

  const result = await MentorCollection.findOne({
    _id: new ObjectId(req.params.id),
  })

  if (!result) return notFound(res, "Tuition not found")

  res.send(result)
})

app.post("/mentor-tuition-post", verifyToken, async (req, res) => {
  const mentorEmail = req.user.email

  if (!mentorEmail) {
    return badRequest(res, "mentorEmail is required")
  }

  const errors = []

  const title = String(req.body.title || "").trim()
  const subject = String(req.body.subject || "").trim()
  const classLevel = String(req.body.classLevel || "").trim()
  const monthlyFee = Number(req.body.monthlyFee)
  const classDays = Array.isArray(req.body.classDays)
    ? req.body.classDays
    : []

  if (title.length < 5) {
    errors.push("title must be at least 5 characters")
  }

  if (!subject) errors.push("subject is required")
  if (!classLevel) errors.push("classLevel is required")

  if (!Number.isFinite(monthlyFee) || monthlyFee < 500) {
    errors.push("monthlyFee must be at least 500")
  }

  if (classDays.length === 0) {
    errors.push("select at least one class day")
  }

  if (errors.length) {
    return badRequest(res, errors.join(", "))
  }

  const user = await UserCollection.findOne({
    email: {
      $regex: `^${escapeRegex(String(mentorEmail).trim())}$`,
      $options: "i",
    },
  })

  const plan = user?.plan || "free"

  if (plan !== "pro") {
    const count = await MentorCollection.countDocuments({
      $or: [
        {
          mentorEmail: {
            $regex: `^${escapeRegex(String(mentorEmail).trim())}$`,
            $options: "i",
          },
        },
        {
          tutorEmail: {
            $regex: `^${escapeRegex(String(mentorEmail).trim())}$`,
            $options: "i",
          },
        },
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
    approvalStatus: "pending",
    isActive: true,
    createdAt: new Date().toISOString(),
  }

  const result = await MentorCollection.insertOne(data)

  res.send(result)
})

app.put("/mentor-tuition-post/:id", verifyToken, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid tuition id")
  }

  const existing = await MentorCollection.findOne({
    _id: new ObjectId(req.params.id),
  })

  if (!existing) return notFound(res, "Tuition not found")

  const ownerEmail = String(
    existing.mentorEmail || existing.tutorEmail || ""
  ).toLowerCase()

  const userEmail = String(req.user.email || "").toLowerCase()
  const isAdmin = (req.user.role || "").toLowerCase() === "admin"

  if (!isAdmin && ownerEmail !== userEmail) {
    return forbidden(res, "You can only update your own tuition")
  }

  const result = await MentorCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: cleanUpdateBody(req.body) }
  )

  res.send(result)
})

app.delete("/mentor-tuition-post/:id", verifyToken, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid tuition id")
  }

  const existing = await MentorCollection.findOne({
    _id: new ObjectId(req.params.id),
  })

  if (!existing) return notFound(res, "Tuition not found")

  const ownerEmail = String(
    existing.mentorEmail || existing.tutorEmail || ""
  ).toLowerCase()

  const userEmail = String(req.user.email || "").toLowerCase()
  const isAdmin = (req.user.role || "").toLowerCase() === "admin"

  if (!isAdmin && ownerEmail !== userEmail) {
    return forbidden(res, "You can only delete your own tuition")
  }

  const result = await MentorCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })

  res.send(result)
})


// ------------------------------------------------------------
// BOOKMARKS
// ------------------------------------------------------------
app.post("/bookmarks", verifyToken, async (req, res) => {
  const studentEmail = req.user.email
  const { tuitionId } = req.body

  if (!studentEmail) {
    return badRequest(res, "studentEmail is required")
  }

  if (!isValidId(String(tuitionId))) {
    return badRequest(res, "Invalid tuitionId")
  }

  const tuition = await MentorCollection.findOne({
    _id: new ObjectId(String(tuitionId)),
  })

  if (!tuition) return notFound(res, "Tuition not found")

  const user = await UserCollection.findOne({
    email: {
      $regex: `^${escapeRegex(String(studentEmail).trim())}$`,
      $options: "i",
    },
  })

  if (!user) return notFound(res, "User not found")

  const plan = user?.plan || "free"

  const existing = Array.isArray(user?.bookmarkedTuitions)
    ? user.bookmarkedTuitions
    : []

  if (existing.includes(String(tuitionId))) {
    return res.send({
      success: true,
      message: "Already bookmarked",
      bookmarks: existing,
    })
  }

  if (
    plan !== "pro" &&
    existing.length >= FREE_STUDENT_BOOKMARK_LIMIT
  ) {
    return res.status(403).send({
      success: false,
      message: `Free plan limit reached (${existing.length}/${FREE_STUDENT_BOOKMARK_LIMIT}). Upgrade to Pro for unlimited bookmarks.`,
    })
  }

  await UserCollection.updateOne(
    { _id: user._id },
    { $addToSet: { bookmarkedTuitions: String(tuitionId) } }
  )

  res.send({
    success: true,
    message: "Bookmarked successfully",
  })
})

app.get("/bookmarks", verifyToken, async (req, res) => {
  const studentEmail = req.user.email

  const user = await UserCollection.findOne({
    email: {
      $regex: `^${escapeRegex(String(studentEmail).trim())}$`,
      $options: "i",
    },
  })

  if (!user) return notFound(res, "User not found")

  const ids = (user?.bookmarkedTuitions || [])
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id))

  const tuitions = ids.length
    ? await MentorCollection.find({
        _id: { $in: ids },
      }).toArray()
    : []

  res.send({
    plan: user?.plan || "free",
    limit: user?.plan === "pro"
      ? null
      : FREE_STUDENT_BOOKMARK_LIMIT,
    used: (user?.bookmarkedTuitions || []).length,
    isPremium: user?.plan === "pro",
    tuitions,
  })
})

app.delete("/bookmarks", verifyToken, async (req, res) => {
  const studentEmail = req.user.email
  const tuitionId = req.query.tuitionId || req.body.tuitionId

  if (!studentEmail) {
    return badRequest(res, "studentEmail is required")
  }

  if (!tuitionId) {
    return badRequest(res, "tuitionId is required")
  }

  await UserCollection.updateOne(
    {
      email: {
        $regex: `^${escapeRegex(String(studentEmail).trim())}$`,
        $options: "i",
      },
    },
    {
      $pull: {
        bookmarkedTuitions: String(tuitionId),
      },
    }
  )

  res.send({
    success: true,
    message: "Bookmark removed",
  })
})


// ------------------------------------------------------------
// APPLICATIONS
// ------------------------------------------------------------

app.get("/tuition-apply/counts", async (req, res) => {
  try {
    const counts = await ApplicationCollection.aggregate([
      {
        $group: {
          _id: "$tuitionId",
          count: { $sum: 1 },
        },
      },
    ]).toArray()

    const map = {}
    for (const c of counts) {
      if (c._id) map[String(c._id)] = c.count
    }

    res.send({
      success: true,
      counts: map,
    })
  } catch (error) {
    console.log("GET /tuition-apply/counts error:", error)
    res.status(500).send({
      success: false,
      message: "Failed to fetch application counts",
    })
  }
})

app.post("/tuition-apply", verifyToken, async (req, res) => {
  const { tuitionId } = req.body
  const email = req.user.email

  if (!tuitionId) {
    return badRequest(res, "tuitionId is required")
  }

  if (!isValidId(String(tuitionId))) {
    return badRequest(res, "Invalid tuitionId")
  }

  if (!email) {
    return badRequest(res, "studentEmail is required")
  }

  const existing = await ApplicationCollection.findOne({
    studentEmail: {
      $regex: `^${escapeRegex(String(email).trim())}$`,
      $options: "i",
    },
    tuitionId: String(tuitionId),
    status: "pending",
  })

  if (existing) {
    return res.status(409).send({
      success: false,
      message: "You have already applied to this tuition",
    })
  }

  const data = {
    ...req.body,
    studentEmail: email,
    tuitionId: String(tuitionId),
    status: "pending",
    createdAt: new Date().toISOString(),
  }

  const result = await ApplicationCollection.insertOne(data)

  res.send(result)
})

app.get("/tuition-apply", verifyToken, async (req, res) => {
  try {
    const filter = await buildRoleAwareFilter(req)

    const result = await ApplicationCollection.find(filter)
      .sort({ createdAt: -1 })
      .toArray()

    console.log("[GET /tuition-apply] result count:", result.length)

    res.send(result)
  } catch (error) {
    console.log("GET /tuition-apply error:", error)
    res.status(500).send({
      success: false,
      message: "Failed to fetch applications",
    })
  }
})

app.put("/tuition-apply/:id", verifyToken, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid application id")
  }

  const { status } = req.body

  if (!status) {
    return badRequest(res, "status is required")
  }

  const result = await ApplicationCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status, updatedAt: new Date().toISOString() } }
  )

  res.send(result)
})

app.delete("/tuition-apply/:id", verifyToken, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid application id")
  }

  const result = await ApplicationCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })

  res.send(result)
})


// Alternative applications endpoints
app.post("/applications", verifyToken, async (req, res) => {
  const { tuitionId } = req.body
  const email = req.user.email

  if (!tuitionId) {
    return badRequest(res, "tuitionId is required")
  }

  if (!isValidId(String(tuitionId))) {
    return badRequest(res, "Invalid tuitionId")
  }

  const existing = await ApplicationCollection.findOne({
    studentEmail: {
      $regex: `^${escapeRegex(String(email).trim())}$`,
      $options: "i",
    },
    tuitionId: String(tuitionId),
    status: "pending",
  })

  if (existing) {
    return res.status(409).send({
      success: false,
      message: "You have already applied to this tuition",
    })
  }

  const data = {
    ...req.body,
    studentEmail: email,
    tuitionId: String(tuitionId),
    status: req.body?.status || "pending",
    createdAt: req.body?.createdAt || new Date().toISOString(),
  }

  const result = await ApplicationCollection.insertOne(data)

  res.send(result)
})

app.get("/applications", verifyToken, async (req, res) => {
  try {
    const filter = await buildRoleAwareFilter(req)

    const result = await ApplicationCollection.find(filter)
      .sort({ createdAt: -1 })
      .toArray()

    console.log("[GET /applications] result count:", result.length)

    res.send(result)
  } catch (error) {
    console.log("GET /applications error:", error)
    res.status(500).send({
      success: false,
      message: "Failed to fetch applications",
    })
  }
})

app.put("/applications/:id", verifyToken, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid application id")
  }

  const { status } = req.body

  if (!status) {
    return badRequest(res, "status is required")
  }

  const result = await ApplicationCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status, updatedAt: new Date().toISOString() } }
  )

  res.send(result)
})


// ------------------------------------------------------------
// PAYMENTS (Stripe)
// ------------------------------------------------------------
app.post("/payments/checkout-verify", verifyToken, async (req, res) => {
  const { sessionId } = req.body

  if (!sessionId) {
    return badRequest(res, "Session ID is required")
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
    return res.send({
      success: false,
      message: "Payment verification failed",
    })
  }

  const existingPayment = await PaymentCollection.findOne({ sessionId })

  if (existingPayment) {
    return res.send({
      success: false,
      message: "Payment already verified",
    })
  }

  if (!metadata?.userId || !ObjectId.isValid(metadata.userId)) {
    return badRequest(res, "Invalid userId in metadata")
  }

  const loggedEmail = String(req.user.email || "").toLowerCase()
  const paidEmail = String(customer_email || "").toLowerCase()

  if (loggedEmail && paidEmail && loggedEmail !== paidEmail) {
    return forbidden(res, "This payment does not belong to you")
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

  res.send({
    success: true,
    result,
    updateResult,
  })
})

app.get("/payments/my", verifyToken, async (req, res) => {
  const email = req.user.email

  const payments = await PaymentCollection.find({
    $or: [
      {
        userEmail: {
          $regex: `^${escapeRegex(String(email).trim())}$`,
          $options: "i",
        },
      },
      {
        customer_email: {
          $regex: `^${escapeRegex(String(email).trim())}$`,
          $options: "i",
        },
      },
    ],
  })
    .sort({ paidAt: -1 })
    .toArray()

  res.send({
    success: true,
    payments,
  })
})

app.get("/payments", verifyAdmin, async (req, res) => {
  const payments = await PaymentCollection.find()
    .sort({ paidAt: -1 })
    .toArray()

  res.send({
    success: true,
    payments,
  })
})


// ------------------------------------------------------------
// RATINGS
// ------------------------------------------------------------
app.get("/ratings", verifyToken, async (req, res) => {
  try {
    const tuitionId = String(req.query.tuitionId || "").trim()
    const filter = tuitionId ? { tuitionId } : {}

    const ratings = await RatingCollection.find(filter)
      .sort({ createdAt: -1 })
      .toArray()

    const count = ratings.length

    const avg = count > 0
      ? ratings.reduce(
          (sum, item) => sum + (Number(item.rating) || 0),
          0
        ) / count
      : 0

    res.send({
      ratings: ratings.map((r) => ({
        ...r,
        _id: r._id?.toString(),
      })),
      avgRating: Number(avg.toFixed(2)),
      count,
    })
  } catch (error) {
    console.log("GET /ratings error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to fetch ratings",
    })
  }
})

app.post("/ratings", verifyToken, async (req, res) => {
  try {
    const {
      tuitionId,
      rating,
      comment,
      reviewerName,
      reviewerEmail,
    } = req.body || {}

    const cleanTuitionId = String(tuitionId || "").trim()
    const cleanRating = Number(rating)
    const cleanComment = typeof comment === "string"
      ? comment.trim()
      : ""

    const cleanReviewerName =
      typeof reviewerName === "string" && reviewerName.trim()
        ? reviewerName.trim()
        : "Anonymous"

    const cleanReviewerEmail = String(
      req.user.email || ""
    ).trim().toLowerCase()

    const cleanReviewerId =
      req.user.sub || req.user.email || ""

    if (!cleanTuitionId) {
      return badRequest(res, "tuitionId is required")
    }

    if (!isValidId(cleanTuitionId)) {
      return badRequest(res, "Invalid tuitionId")
    }

    if (
      !Number.isInteger(cleanRating) ||
      cleanRating < 1 ||
      cleanRating > 5
    ) {
      return badRequest(
        res,
        "rating must be an integer between 1 and 5"
      )
    }

    if (cleanComment.length > 1000) {
      return badRequest(
        res,
        "comment must be at most 1000 characters"
      )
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

        return res.send({
          success: true,
          updated: true,
        })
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
      rating: {
        ...doc,
        _id: result.insertedId.toString(),
      },
    })
  } catch (error) {
    console.log("POST /ratings error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to save rating",
    })
  }
})


// ------------------------------------------------------------
// STATS (public)
// ------------------------------------------------------------
app.get("/stats", async (req, res) => {
  const users = await UserCollection.find().toArray()

  const tuitions = await MentorCollection.find({
    approvalStatus: "approved",
    isActive: true,
  }).toArray()

  const ratings = await RatingCollection.find().toArray()

  const totalApplications = await ApplicationCollection.countDocuments()

  const mentors = users.filter(
    (u) => (u.role || "").toLowerCase() === "mentor"
  ).length

  const students = users.filter(
    (u) => (u.role || "").toLowerCase() === "student"
  ).length

  const avg = ratings.length > 0
    ? ratings.reduce(
        (s, r) => s + Number(r.rating || 0),
        0
      ) / ratings.length
    : 0

  res.send({
    mentors,
    students,
    tuitions: tuitions.length,
    avgRating: Number(avg.toFixed(1)),
    ratingCount: ratings.length,
    applications: totalApplications,
  })
})


// ------------------------------------------------------------
// Health check
// ------------------------------------------------------------
app.get("/", (req, res) => {
  res.send({
    message: "Server is running fine",
  })
})


// ------------------------------------------------------------
// Error handler
// ------------------------------------------------------------
app.use((error, req, res, next) => {
  console.error("Server error:", error)

  res.status(500).send({
    success: false,
    message: "Internal Server Error",
  })
})

export default app