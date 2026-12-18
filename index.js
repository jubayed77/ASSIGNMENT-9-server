import express from "express"
import { MongoClient, ObjectId } from "mongodb"
import "dotenv/config"
import cors from "cors"
import Stripe from "stripe"
import { createRemoteJWKSet, jwtVerify } from "jose"

if (!process.env.STRIPE_SECRET_KEY) {
  throw new Error("STRIPE_SECRET_KEY is missing from environment variables")
}

if (!process.env.MONGODB_URI) {
  throw new Error("MONGODB_URI is missing from environment variables")
}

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
  exposedHeaders: ["Content-Length"],
  maxAge: 86400,
  optionsSuccessStatus: 204,
}

app.use(cors(corsOptions))
app.use(express.json({ limit: "10mb" }))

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

const TUITION_EDITABLE_FIELDS = [
  "title",
  "subject",
  "classLevel",
  "mode",
  "tuitionType",
  "location",
  "maxStudents",
  "monthlyFee",
  "daysPerWeek",
  "classDays",
  "startTime",
  "endTime",
  "description",
  "image",
  "category",
  "mentorId",
  "mentorName",
]


// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------
let remoteJWKS

function getRemoteJWKS() {
  if (!remoteJWKS) {
    const clientUrl = String(process.env.CLIENT_URL || "").replace(/\/$/, "")

    if (!clientUrl) {
      throw new Error("CLIENT_URL is missing from environment variables")
    }

    remoteJWKS = createRemoteJWKSet(
      new URL(`${clientUrl}/api/auth/jwks`)
    )
  }

  return remoteJWKS
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function isValidId(id) {
  return typeof id === "string" && /^[a-fA-F0-9]{24}$/.test(id)
}

function cleanUpdateBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {}

  const copy = { ...body }

  delete copy._id
  delete copy.password
  delete copy.passwordHash

  return copy
}

function pickAllowedFields(body, allowedFields) {
  const result = {}

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return result
  }

  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      result[field] = body[field]
    }
  }

  return result
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase()
}

function emailRegex(value) {
  return {
    $regex: `^${escapeRegex(String(value).trim())}$`,
    $options: "i",
  }
}

function badRequest(res, message) {
  return res.status(400).send({
    success: false,
    message,
  })
}

function notFound(res, message = "Not found") {
  return res.status(404).send({
    success: false,
    message,
  })
}

function forbidden(res, message = "Not allowed") {
  return res.status(403).send({
    success: false,
    message,
  })
}

function normalizeRole(role) {
  return String(role || "").trim().toLowerCase()
}

function isTuitionOwner(tuition, email) {
  const userEmail = normalizeEmail(email)

  if (!userEmail || !tuition) return false

  const owners = [
    tuition.mentorEmail,
    tuition.tutorEmail,
  ]
    .map(normalizeEmail)
    .filter(Boolean)

  return owners.includes(userEmail)
}

function getStudentIdentity(user) {
  return {
    email: normalizeEmail(user?.email),
    id: String(user?.sub || user?.userId || ""),
  }
}

function getStatusFromBody(body) {
  const status = String(body?.status || "").trim().toLowerCase()

  return status && status.length <= 30 ? status : null
}

function getApplicationExtraFields(body) {
  const data = cleanUpdateBody(body)

  for (const key of [
    "tuitionId",
    "studentEmail",
    "studentId",
    "mentorEmail",
    "mentorId",
    "status",
    "createdAt",
    "updatedAt",
    "_id",
  ]) {
    delete data[key]
  }

  return data
}


// ------------------------------------------------------------
// Auth middleware
// ------------------------------------------------------------
async function authenticateRequest(req, res) {
  const authHeader = req.headers.authorization

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).send({ success: false, message: "Unauthorized" })
    return false
  }

  const token = authHeader.slice(7).trim()

  if (!token) {
    res.status(401).send({ success: false, message: "Token not found" })
    return false
  }

  if (token.length > 6000) {
    res.status(431).send({
      success: false,
      message: "Auth token too large. Please log out and log in again.",
    })
    return false
  }

  try {
    const { payload } = await jwtVerify(token, getRemoteJWKS())

    if (!payload.email) {
      res.status(401).send({ success: false, message: "User email missing in token" })
      return false
    }

    req.user = payload
    return true
  } catch (error) {
    console.log("[auth] jwt error:", error?.message)
    res.status(401).send({ success: false, message: "Invalid or expired token" })
    return false
  }
}

const verifyToken = async (req, res, next) => {
  const authenticated = await authenticateRequest(req, res)

  if (!authenticated) return

  next()
}

const verifyAdmin = async (req, res, next) => {
  const authenticated = await authenticateRequest(req, res)

  if (!authenticated) return

  if (normalizeRole(req.user.role) !== "admin") {
    return forbidden(
      res,
      "আপনি অ্যাডমিন নন! এই কাজটি করার অনুমতি আপনার নেই।"
    )
  }

  next()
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
    filter.studentEmail = emailRegex(studentEmail)
  }

  if (studentId) {
    filter.studentId = String(studentId)
  }

  if (status) {
    filter.status = String(status)
  }

  const directTuitionId = tuitionId
    ? String(tuitionId)
    : null

  if (mentorEmail || mentorId) {
    const tuitionFilter = {}

    if (mentorEmail) {
      tuitionFilter.$or = [
        { mentorEmail: emailRegex(mentorEmail) },
        { tutorEmail: emailRegex(mentorEmail) },
      ]
    }

    if (mentorId) {
      tuitionFilter.mentorId = String(mentorId)
    }

    const mentorTuitions = await MentorCollection
      .find(tuitionFilter)
      .toArray()

    const mentorTuitionIds = mentorTuitions.map(
      (tuition) => String(tuition._id)
    )

    if (directTuitionId) {
      filter.tuitionId = mentorTuitionIds.includes(directTuitionId)
        ? directTuitionId
        : { $in: [] }
    } else {
      filter.tuitionId = {
        $in: mentorTuitionIds,
      }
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
  const role = normalizeRole(req.user.role)
  const userEmail = normalizeEmail(req.user.email)

  const query = { ...req.query }

  if (role === "admin") {
    return buildApplicationFilter(query)
  }

  if (role === "mentor") {
    if (!userEmail) {
      throw new Error("Mentor email missing in token")
    }

    delete query.mentorId
    delete query.studentEmail
    delete query.studentId

    query.mentorEmail = userEmail

    return buildApplicationFilter(query)
  }

  if (role === "student") {
    if (!userEmail) {
      throw new Error("Student email missing in token")
    }

    delete query.mentorEmail
    delete query.mentorId
    delete query.studentId

    query.studentEmail = userEmail

    return buildApplicationFilter(query)
  }

  const error = new Error(
    "Your account role is not allowed to view applications"
  )

  error.statusCode = 403

  throw error
}


// ------------------------------------------------------------
// Application ownership helpers
// ------------------------------------------------------------
async function canManageApplication(req, application) {
  if (!application) return false

  const role = normalizeRole(req.user.role)

  if (role === "admin") return true

  if (role !== "mentor") return false

  const tuitionId = String(application.tuitionId || "")

  if (!isValidId(tuitionId)) return false

  const tuition = await MentorCollection.findOne({
    _id: new ObjectId(tuitionId),
  })

  return isTuitionOwner(tuition, req.user.email)
}


// ------------------------------------------------------------
// USERS (admin only)
// ------------------------------------------------------------
app.get("/users", verifyAdmin, async (req, res) => {
  try {
    const result = await UserCollection.find(
      {},
      {
        projection: {
          password: 0,
          passwordHash: 0,
          resetPasswordToken: 0,
        },
      }
    ).toArray()

    res.send(result)
  } catch (error) {
    console.log("GET /users error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to fetch users",
    })
  }
})

app.put("/users/:id", verifyAdmin, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return badRequest(res, "Invalid user id")
    }

    const updateData = cleanUpdateBody(req.body)

    if (Object.keys(updateData).length === 0) {
      return badRequest(res, "No valid fields provided")
    }

    const result = await UserCollection.updateOne(
      {
        _id: new ObjectId(req.params.id),
      },
      {
        $set: updateData,
      }
    )

    if (result.matchedCount === 0) {
      return notFound(res, "User not found")
    }

    res.send(result)
  } catch (error) {
    console.log("PUT /users/:id error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to update user",
    })
  }
})

app.delete("/users/:id", verifyAdmin, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return badRequest(res, "Invalid user id")
    }

    const result = await UserCollection.deleteOne({
      _id: new ObjectId(req.params.id),
    })

    if (result.deletedCount === 0) {
      return notFound(res, "User not found")
    }

    res.send(result)
  } catch (error) {
    console.log("DELETE /users/:id error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to delete user",
    })
  }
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
          let: {
            tid: {
              $toString: "$_id",
            },
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $eq: ["$tuitionId", "$$tid"],
                },
              },
            },
            {
              $count: "count",
            },
          ],
          as: "applicationStats",
        },
      },
      {
        $addFields: {
          applicationCount: {
            $ifNull: [
              {
                $arrayElemAt: [
                  "$applicationStats.count",
                  0,
                ],
              },
              0,
            ],
          },
        },
      },
      {
        $project: {
          applicationStats: 0,
        },
      },
      {
        $sort: {
          applicationCount: -1,
          createdAt: -1,
        },
      },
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

app.get(
  "/mentor-tuition-post/admin/all",
  verifyAdmin,
  async (req, res) => {
    try {
      const result = await MentorCollection
        .find()
        .sort({ createdAt: -1 })
        .toArray()

      res.send(result)
    } catch (error) {
      console.log("GET /mentor-tuition-post/admin/all error:", error)

      res.status(500).send({
        success: false,
        message: "Failed to fetch tuitions",
      })
    }
  }
)


// ------------------------------------------------------------
// ADMIN MODERATION ROUTES
// ⚠️ MUST stay BEFORE /mentor-tuition-post/:id
// ------------------------------------------------------------
app.get(
  "/mentor-tuition-post/admin/by-status",
  verifyAdmin,
  async (req, res) => {
    try {
      const status = String(
        req.query.status || ""
      ).trim().toLowerCase()

      if (!["pending", "approved", "rejected"].includes(status)) {
        return badRequest(
          res,
          "status must be pending | approved | rejected"
        )
      }

      const result = await MentorCollection
        .find({ approvalStatus: status })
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
  }
)

app.patch(
  "/mentor-tuition-post/:id/approval",
  verifyAdmin,
  async (req, res) => {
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
        {
          _id: new ObjectId(req.params.id),
        },
        {
          $set: update,
        }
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
  }
)

app.get(
  "/mentor-tuition-post/admin/stats",
  verifyAdmin,
  async (req, res) => {
    try {
      const [pending, approved, rejected] = await Promise.all([
        MentorCollection.countDocuments({
          approvalStatus: "pending",
        }),
        MentorCollection.countDocuments({
          approvalStatus: "approved",
        }),
        MentorCollection.countDocuments({
          approvalStatus: "rejected",
        }),
      ])

      res.send({
        pending,
        approved,
        rejected,
      })
    } catch (error) {
      console.log("GET /mentor-tuition-post/admin/stats error:", error)

      res.status(500).send({
        success: false,
        message: "Failed to fetch stats",
      })
    }
  }
)


// ------------------------------------------------------------
// MENTOR OWN TUITIONS ROUTES
// ⚠️ MUST stay BEFORE /mentor-tuition-post/:id
// ------------------------------------------------------------
app.get(
  "/mentor-tuition-post/my",
  verifyToken,
  async (req, res) => {
    try {
      const email = normalizeEmail(req.user.email)

      if (!email) {
        return badRequest(res, "Mentor email missing in token")
      }

      const filter = {
        $or: [
          { mentorEmail: emailRegex(email) },
          { tutorEmail: emailRegex(email) },
        ],
      }

      let status = String(
        req.query.status || ""
      ).trim().toLowerCase()

      if (status === "cancelled" || status === "canceled") {
        status = "rejected"
      }

      if (status && status !== "all") {
        if (!["pending", "approved", "rejected"].includes(status)) {
          return badRequest(
            res,
            "status must be pending | approved | rejected | all"
          )
        }

        filter.approvalStatus = status
      }

      const result = await MentorCollection
        .find(filter)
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
  }
)

app.get(
  "/mentor-tuition-post/my/stats",
  verifyToken,
  async (req, res) => {
    try {
      const email = normalizeEmail(req.user.email)

      if (!email) {
        return badRequest(res, "Mentor email missing in token")
      }

      const baseFilter = {
        $or: [
          { mentorEmail: emailRegex(email) },
          { tutorEmail: emailRegex(email) },
        ],
      }

      const [
        pending,
        approved,
        rejected,
        total,
      ] = await Promise.all([
        MentorCollection.countDocuments({
          ...baseFilter,
          approvalStatus: "pending",
        }),
        MentorCollection.countDocuments({
          ...baseFilter,
          approvalStatus: "approved",
        }),
        MentorCollection.countDocuments({
          ...baseFilter,
          approvalStatus: "rejected",
        }),
        MentorCollection.countDocuments(baseFilter),
      ])

      res.send({
        pending,
        approved,
        rejected,
        total,
      })
    } catch (error) {
      console.log("GET /mentor-tuition-post/my/stats error:", error)

      res.status(500).send({
        success: false,
        message: "Failed to fetch your tuition stats",
      })
    }
  }
)


// ------------------------------------------------------------
// ⚠️ End of static routes — dynamic :id route comes next
// ------------------------------------------------------------
app.get("/mentor-tuition-post/:id", async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return badRequest(res, "Invalid tuition id")
    }

    const result = await MentorCollection.findOne({
      _id: new ObjectId(req.params.id),
    })

    if (!result) {
      return notFound(res, "Tuition not found")
    }

    const isPublic =
      result.approvalStatus === "approved" &&
      result.isActive === true

    if (!isPublic) {
      if (!req.headers.authorization) {
        return notFound(res, "Tuition not found")
      }

      const authenticated = await authenticateRequest(req, res)

      if (!authenticated) return

      const isAdmin = normalizeRole(req.user.role) === "admin"
      const isOwner = isTuitionOwner(result, req.user.email)

      if (!isAdmin && !isOwner) {
        return notFound(res, "Tuition not found")
      }
    }

    res.send(result)
  } catch (error) {
    console.log("GET /mentor-tuition-post/:id error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to fetch tuition",
    })
  }
})


// ------------------------------------------------------------
// CREATE TUITION
// ------------------------------------------------------------
app.post("/mentor-tuition-post", verifyToken, async (req, res) => {
  try {
    const mentorEmail = normalizeEmail(req.user?.email)

    if (!mentorEmail) {
      return badRequest(
        res,
        "Mentor email is required (token email missing)"
      )
    }

    const errors = []

    const title = String(req.body?.title || "").trim()
    const subject = String(req.body?.subject || "").trim()
    const classLevel = String(req.body?.classLevel || "").trim()
    const monthlyFee = Number(req.body?.monthlyFee)

    const classDays = Array.isArray(req.body?.classDays)
      ? req.body.classDays
          .filter((day) => typeof day === "string")
          .map((day) => day.trim())
          .filter(Boolean)
      : []

    if (title.length < 5) {
      errors.push("title must be at least 5 characters")
    }

    if (!subject) {
      errors.push("subject is required")
    }

    if (!classLevel) {
      errors.push("classLevel is required")
    }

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
      email: emailRegex(mentorEmail),
    })

    if (!user) {
      return notFound(res, "User not found")
    }

    const plan = String(user.plan || "free").toLowerCase()

    if (plan !== "pro") {
      const count = await MentorCollection.countDocuments({
        $or: [
          { mentorEmail: emailRegex(mentorEmail) },
          { tutorEmail: emailRegex(mentorEmail) },
        ],
      })

      if (count >= FREE_MENTOR_POST_LIMIT) {
        return res.status(403).send({
          success: false,
          message: `Free plan limit reached (${count}/${FREE_MENTOR_POST_LIMIT}). Upgrade to Pro to post unlimited tuitions.`,
        })
      }
    }

    // Accept image from any legacy/client field name.
    const rawImage =
      req.body?.image ?? req.body?.imageUrl ?? req.body?.bannerImage
    const image =
      typeof rawImage === "string" && rawImage.trim()
        ? rawImage.trim().slice(0, 500000000)
        : null

    const modeRaw = String(req.body?.mode || "").trim()
    const mode = modeRaw === "Online" || modeRaw === "Offline" ? modeRaw : ""

    const tuitionType =
      typeof req.body?.tuitionType === "string"
        ? req.body.tuitionType.trim().slice(0, 100)
        : ""

    const location =
      typeof req.body?.location === "string"
        ? req.body.location.trim().slice(0, 20000000000)
        : ""

    const maxStudents =
      req.body?.maxStudents === null || req.body?.maxStudents === ""
        ? null
        : Number.isFinite(Number(req.body?.maxStudents))
          ? Number(req.body.maxStudents)
          : null

    const daysPerWeek =
      req.body?.daysPerWeek === null || req.body?.daysPerWeek === ""
        ? null
        : Number.isFinite(Number(req.body?.daysPerWeek))
          ? Number(req.body.daysPerWeek)
          : null

    const startTime =
      typeof req.body?.startTime === "string"
        ? req.body.startTime.trim().slice(0, 50)
        : ""

    const endTime =
      typeof req.body?.endTime === "string"
        ? req.body.endTime.trim().slice(0, 50)
        : ""

    const mentorId =
      typeof req.body?.mentorId === "string"
        ? req.body.mentorId.trim().slice(0, 100)
        : ""

    const mentorName =
      typeof req.body?.mentorName === "string"
        ? req.body.mentorName.trim().slice(0, 100)
        : ""

    const data = {
      title,
      subject,
      classLevel,
      mode,
      tuitionType,
      location,
      maxStudents,
      monthlyFee,
      daysPerWeek,
      classDays,
      startTime,
      endTime,

      description:
        typeof req.body?.description === "string"
          ? req.body.description.trim().slice(0, 500000000000000)
          : "",

      image,

      ...(req.body?.category
        ? {
            category: String(req.body.category)
              .trim()
              .slice(0, 100000000000),
          }
        : {}),

      mentorId,
      mentorName,
      mentorEmail,
      tutorEmail: mentorEmail,

      approvalStatus: "pending",
      isActive: true,
      createdAt: new Date().toISOString(),
    }

    const result = await MentorCollection.insertOne(data)

    res.status(201).send({
      success: true,
      insertedId: result.insertedId,
    })
  } catch (error) {
    console.log("POST /mentor-tuition-post error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to create tuition",
    })
  }
})


// ------------------------------------------------------------
// UPDATE TUITION
// ------------------------------------------------------------
app.put(
  "/mentor-tuition-post/:id",
  verifyToken,
  async (req, res) => {
    try {
      if (!isValidId(req.params.id)) {
        return badRequest(res, "Invalid tuition id")
      }

      const existing = await MentorCollection.findOne({
        _id: new ObjectId(req.params.id),
      })

      if (!existing) {
        return notFound(res, "Tuition not found")
      }

      const role = normalizeRole(req.user.role)
      const isAdmin = role === "admin"
      const isOwner = isTuitionOwner(existing, req.user.email)

      if (!isAdmin && !isOwner) {
        return forbidden(
          res,
          "You can only update your own tuition"
        )
      }

      // Normalize image field names before picking allowed fields.
      const body = { ...(req.body || {}) }
      body.image = body.image ?? body.imageUrl ?? body.bannerImage

      const updateData = pickAllowedFields(
        body,
        TUITION_EDITABLE_FIELDS
      )

      if (Object.keys(updateData).length === 0) {
        return badRequest(res, "No editable fields provided")
      }

      if (updateData.title !== undefined) {
        updateData.title = String(updateData.title).trim()

        if (updateData.title.length < 5) {
          return badRequest(
            res,
            "title must be at least 5 characters"
          )
        }
      }

      if (updateData.monthlyFee !== undefined) {
        updateData.monthlyFee = Number(updateData.monthlyFee)

        if (
          !Number.isFinite(updateData.monthlyFee) ||
          updateData.monthlyFee < 500
        ) {
          return badRequest(
            res,
            "monthlyFee must be at least 500"
          )
        }
      }

      if (updateData.classDays !== undefined) {
        if (!Array.isArray(updateData.classDays)) {
          return badRequest(
            res,
            "classDays must be an array"
          )
        }

        updateData.classDays = updateData.classDays
          .filter((day) => typeof day === "string")
          .map((day) => day.trim())
          .filter(Boolean)

        if (updateData.classDays.length === 0) {
          return badRequest(
            res,
            "select at least one class day"
          )
        }
      }

      for (const field of [
        "subject",
        "classLevel",
        "category",
        "location",
        "mode",
        "tuitionType",
        "startTime",
        "endTime",
        "mentorId",
        "mentorName",
      ]) {
        if (updateData[field] !== undefined) {
          updateData[field] = String(updateData[field]).trim()
        }
      }

      if (updateData.mode !== undefined) {
        updateData.mode =
          updateData.mode === "Online" || updateData.mode === "Offline"
            ? updateData.mode
            : ""
      }

      if (updateData.maxStudents !== undefined) {
        updateData.maxStudents =
          updateData.maxStudents === null || updateData.maxStudents === ""
            ? null
            : Number.isFinite(Number(updateData.maxStudents))
              ? Number(updateData.maxStudents)
              : null
      }

      if (updateData.daysPerWeek !== undefined) {
        updateData.daysPerWeek =
          updateData.daysPerWeek === null || updateData.daysPerWeek === ""
            ? null
            : Number.isFinite(Number(updateData.daysPerWeek))
              ? Number(updateData.daysPerWeek)
              : null
      }

      if (updateData.description !== undefined) {
        updateData.description = String(updateData.description)
          .trim()
          .slice(0, 5000)
      }

      if (updateData.image !== undefined) {
        updateData.image =
          typeof updateData.image === "string" && updateData.image.trim()
            ? updateData.image.trim().slice(0, 500000)
            : null
      }

      updateData.updatedAt = new Date().toISOString()

      const result = await MentorCollection.updateOne(
        {
          _id: new ObjectId(req.params.id),
        },
        {
          $set: updateData,
        }
      )

      res.send(result)
    } catch (error) {
      console.log("PUT /mentor-tuition-post/:id error:", error)

      res.status(500).send({
        success: false,
        message: "Failed to update tuition",
      })
    }
  }
)


// ------------------------------------------------------------
// DELETE TUITION
// ------------------------------------------------------------
app.delete(
  "/mentor-tuition-post/:id",
  verifyToken,
  async (req, res) => {
    try {
      if (!isValidId(req.params.id)) {
        return badRequest(res, "Invalid tuition id")
      }

      const existing = await MentorCollection.findOne({
        _id: new ObjectId(req.params.id),
      })

      if (!existing) {
        return notFound(res, "Tuition not found")
      }

      const role = normalizeRole(req.user.role)
      const isAdmin = role === "admin"
      const isOwner = isTuitionOwner(existing, req.user.email)

      if (!isAdmin && !isOwner) {
        return forbidden(
          res,
          "You can only delete your own tuition"
        )
      }

      const result = await MentorCollection.deleteOne({
        _id: new ObjectId(req.params.id),
      })

      res.send(result)
    } catch (error) {
      console.log("DELETE /mentor-tuition-post/:id error:", error)

      res.status(500).send({
        success: false,
        message: "Failed to delete tuition",
      })
    }
  }
)


// ------------------------------------------------------------
// BOOKMARKS
// ------------------------------------------------------------
app.post("/bookmarks", verifyToken, async (req, res) => {
  try {
    const studentEmail = normalizeEmail(req.user.email)
    const tuitionId = String(req.body?.tuitionId || "")

    if (!studentEmail) {
      return badRequest(res, "Student email is required")
    }

    if (!isValidId(tuitionId)) {
      return badRequest(res, "Invalid tuitionId")
    }

    const tuition = await MentorCollection.findOne({
      _id: new ObjectId(tuitionId),
      approvalStatus: "approved",
      isActive: true,
    })

    if (!tuition) {
      return notFound(res, "Tuition not found")
    }

    const user = await UserCollection.findOne({
      email: emailRegex(studentEmail),
    })

    if (!user) {
      return notFound(res, "User not found")
    }

    const plan = String(user.plan || "free").toLowerCase()

    const existing = Array.isArray(user.bookmarkedTuitions)
      ? user.bookmarkedTuitions.map(String)
      : []

    if (existing.includes(tuitionId)) {
      return res.send({
        success: true,
        message: "Already bookmarked",
        bookmarks: existing,
      })
    }

    const updateFilter = {
      _id: user._id,
    }

    if (plan !== "pro") {
      updateFilter.$expr = {
        $lt: [
          {
            $size: {
              $ifNull: ["$bookmarkedTuitions", []],
            },
          },
          FREE_STUDENT_BOOKMARK_LIMIT,
        ],
      }
    }

    const updateResult = await UserCollection.updateOne(
      updateFilter,
      {
        $addToSet: {
          bookmarkedTuitions: tuitionId,
        },
      }
    )

    if (updateResult.modifiedCount === 0) {
      const latestUser = await UserCollection.findOne(
        {
          _id: user._id,
        },
        {
          projection: {
            bookmarkedTuitions: 1,
          },
        }
      )

      const latestBookmarks = Array.isArray(
        latestUser?.bookmarkedTuitions
      )
        ? latestUser.bookmarkedTuitions.map(String)
        : []

      if (latestBookmarks.includes(tuitionId)) {
        return res.send({
          success: true,
          message: "Already bookmarked",
          bookmarks: latestBookmarks,
        })
      }

      return res.status(403).send({
        success: false,
        message: `Free plan limit reached (${latestBookmarks.length}/${FREE_STUDENT_BOOKMARK_LIMIT}). Upgrade to Pro for unlimited bookmarks.`,
      })
    }

    res.send({
      success: true,
      message: "Bookmarked successfully",
    })
  } catch (error) {
    console.log("POST /bookmarks error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to add bookmark",
    })
  }
})

app.get("/bookmarks", verifyToken, async (req, res) => {
  try {
    const studentEmail = normalizeEmail(req.user.email)

    const user = await UserCollection.findOne({
      email: emailRegex(studentEmail),
    })

    if (!user) {
      return notFound(res, "User not found")
    }

    const ids = (user.bookmarkedTuitions || [])
      .filter((id) => isValidId(String(id)))
      .map((id) => new ObjectId(String(id)))

    const tuitions = ids.length
      ? await MentorCollection.find({
          _id: {
            $in: ids,
          },
          approvalStatus: "approved",
          isActive: true,
        }).toArray()
      : []

    const plan = String(user.plan || "free").toLowerCase()

    res.send({
      plan,
      limit: plan === "pro"
        ? null
        : FREE_STUDENT_BOOKMARK_LIMIT,
      used: (user.bookmarkedTuitions || []).length,
      isPremium: plan === "pro",
      tuitions,
    })
  } catch (error) {
    console.log("GET /bookmarks error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to fetch bookmarks",
    })
  }
})

app.delete("/bookmarks", verifyToken, async (req, res) => {
  try {
    const studentEmail = normalizeEmail(req.user.email)

    const tuitionId = String(
      req.query.tuitionId || req.body?.tuitionId || ""
    )

    if (!studentEmail) {
      return badRequest(res, "Student email is required")
    }

    if (!isValidId(tuitionId)) {
      return badRequest(res, "Invalid tuitionId")
    }

    const result = await UserCollection.updateOne(
      {
        email: emailRegex(studentEmail),
      },
      {
        $pull: {
          bookmarkedTuitions: tuitionId,
        },
      }
    )

    if (result.matchedCount === 0) {
      return notFound(res, "User not found")
    }

    res.send({
      success: true,
      message: "Bookmark removed",
    })
  } catch (error) {
    console.log("DELETE /bookmarks error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to remove bookmark",
    })
  }
})


// ------------------------------------------------------------
// APPLICATIONS
// ------------------------------------------------------------
async function createApplication(req, res) {
  const { tuitionId } = req.body || {}

  const { email, id } = getStudentIdentity(req.user)

  if (!tuitionId) {
    return badRequest(res, "tuitionId is required")
  }

  if (!isValidId(String(tuitionId))) {
    return badRequest(res, "Invalid tuitionId")
  }

  if (!email) {
    return badRequest(res, "Student email is required")
  }

  const tuition = await MentorCollection.findOne({
    _id: new ObjectId(String(tuitionId)),
    approvalStatus: "approved",
    isActive: true,
  })

  if (!tuition) {
    return notFound(res, "Tuition not found or not available")
  }

  const existing = await ApplicationCollection.findOne({
    studentEmail: emailRegex(email),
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
    ...getApplicationExtraFields(req.body),
    studentEmail: email,
    ...(id ? { studentId: id } : {}),
    tuitionId: String(tuitionId),
    status: "pending",
    createdAt: new Date().toISOString(),
  }

  const result = await ApplicationCollection.insertOne(data)

  return res.status(201).send({
    success: true,
    insertedId: result.insertedId,
  })
}

async function getApplications(req, res) {
  try {
    const filter = await buildRoleAwareFilter(req)

    const result = await ApplicationCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray()

    res.send(result)
  } catch (error) {
    console.log("GET applications error:", error)

    res.status(error.statusCode || 500).send({
      success: false,
      message: error.statusCode === 403
        ? error.message
        : "Failed to fetch applications",
    })
  }
}

async function updateApplication(req, res) {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid application id")
  }

  const status = getStatusFromBody(req.body)

  if (!status) {
    return badRequest(
      res,
      "status is required and must be at most 30 characters"
    )
  }

  const application = await ApplicationCollection.findOne({
    _id: new ObjectId(req.params.id),
  })

  if (!application) {
    return notFound(res, "Application not found")
  }

  const allowed = await canManageApplication(
    req,
    application
  )

  if (!allowed) {
    return forbidden(
      res,
      "Only the tuition owner or admin can update this application"
    )
  }

  const result = await ApplicationCollection.updateOne(
    {
      _id: new ObjectId(req.params.id),
    },
    {
      $set: {
        status,
        updatedAt: new Date().toISOString(),
      },
    }
  )

  res.send(result)
}

async function deleteApplication(req, res) {
  if (!isValidId(req.params.id)) {
    return badRequest(res, "Invalid application id")
  }

  const application = await ApplicationCollection.findOne({
    _id: new ObjectId(req.params.id),
  })

  if (!application) {
    return notFound(res, "Application not found")
  }

  const role = normalizeRole(req.user.role)
  const userEmail = normalizeEmail(req.user.email)

  let allowed = role === "admin"

  if (role === "student") {
    allowed =
      normalizeEmail(application.studentEmail) === userEmail &&
      String(application.status || "pending").toLowerCase() === "pending"
  } else if (role === "mentor") {
    allowed = await canManageApplication(req, application)
  }

  if (!allowed) {
    return forbidden(
      res,
      "You are not allowed to delete this application"
    )
  }

  const result = await ApplicationCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })

  res.send(result)
}


// ------------------------------------------------------------
// APPLICATION COUNTS
// ------------------------------------------------------------
app.get("/tuition-apply/counts", async (req, res) => {
  try {
    const counts = await ApplicationCollection.aggregate([
      {
        $group: {
          _id: "$tuitionId",
          count: {
            $sum: 1,
          },
        },
      },
    ]).toArray()

    const map = {}

    for (const count of counts) {
      if (count._id) {
        map[String(count._id)] = count.count
      }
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
  try {
    await createApplication(req, res)
  } catch (error) {
    console.log("POST /tuition-apply error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to submit application",
    })
  }
})

app.get(
  "/tuition-apply",
  verifyToken,
  getApplications
)

app.put(
  "/tuition-apply/:id",
  verifyToken,
  async (req, res) => {
    try {
      await updateApplication(req, res)
    } catch (error) {
      console.log("PUT /tuition-apply/:id error:", error)

      res.status(500).send({
        success: false,
        message: "Failed to update application",
      })
    }
  }
)

app.delete(
  "/tuition-apply/:id",
  verifyToken,
  async (req, res) => {
    try {
      await deleteApplication(req, res)
    } catch (error) {
      console.log("DELETE /tuition-apply/:id error:", error)

      res.status(500).send({
        success: false,
        message: "Failed to delete application",
      })
    }
  }
)


// ------------------------------------------------------------
// ALTERNATIVE APPLICATIONS ENDPOINTS
// ------------------------------------------------------------
app.post("/applications", verifyToken, async (req, res) => {
  try {
    await createApplication(req, res)
  } catch (error) {
    console.log("POST /applications error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to submit application",
    })
  }
})

app.get(
  "/applications",
  verifyToken,
  getApplications
)

app.put(
  "/applications/:id",
  verifyToken,
  async (req, res) => {
    try {
      await updateApplication(req, res)
    } catch (error) {
      console.log("PUT /applications/:id error:", error)

      res.status(500).send({
        success: false,
        message: "Failed to update application",
      })
    }
  }
)


// ------------------------------------------------------------
// PAYMENTS (Stripe)
// ------------------------------------------------------------
app.post(
  "/payments/checkout-verify",
  verifyToken,
  async (req, res) => {
    try {
      const { sessionId } = req.body || {}

      if (!sessionId || typeof sessionId !== "string") {
        return badRequest(res, "Session ID is required")
      }

      const session = await stripe.checkout.sessions.retrieve(
        sessionId
      )

      const {
        status,
        payment_status,
        metadata,
        payment_intent,
        amount_total,
        currency,
      } = session

      const stripeEmail = normalizeEmail(
        session.customer_details?.email ||
        session.customer_email
      )

      const loggedEmail = normalizeEmail(req.user.email)

      if (status !== "complete" || payment_status !== "paid") {
        return res.send({
          success: false,
          message: "Payment verification failed",
        })
      }

      if (!metadata?.userId || !isValidId(String(metadata.userId))) {
        return badRequest(
          res,
          "Invalid userId in metadata"
        )
      }

      if (
        !stripeEmail ||
        !loggedEmail ||
        stripeEmail !== loggedEmail
      ) {
        return forbidden(
          res,
          "This payment does not belong to you"
        )
      }

      const user = await UserCollection.findOne({
        _id: new ObjectId(String(metadata.userId)),
      })

      if (!user) {
        return notFound(res, "Payment user not found")
      }

      if (normalizeEmail(user.email) !== loggedEmail) {
        return forbidden(
          res,
          "This payment does not belong to you"
        )
      }

      const existingPayment = await PaymentCollection.findOne({
        $or: [
          { sessionId },
          { stripeSessionId: sessionId },
        ],
      })

      if (existingPayment) {
        return res.send({
          success: true,
          message: "Payment already verified",
          alreadyVerified: true,
        })
      }

      const updateResult = await UserCollection.updateOne(
        {
          _id: user._id,
          email: emailRegex(loggedEmail),
        },
        {
          $set: {
            plan: "pro",
            premium: true,
          },
        }
      )

      if (updateResult.matchedCount === 0) {
        return notFound(res, "User not found")
      }

      const payment = {
        sessionId,
        stripeSessionId: sessionId,
        status,
        payment_status,
        paymentStatus: payment_status,
        customer_email: stripeEmail,
        userEmail: stripeEmail,
        userId: String(metadata.userId),
        userRole: metadata.userRole || "",
        planName: metadata.planType || "pro",
        amount: (amount_total ?? 0) / 100,
        currency: currency ?? "usd",
        payment_intent,
        transactionId: payment_intent,
        paidAt: new Date(),
        payment_date: new Date(),
      }

      try {
        const result = await PaymentCollection.insertOne(payment)

        return res.send({
          success: true,
          result,
          updateResult,
        })
      } catch (error) {
        if (error?.code === 11000) {
          return res.send({
            success: true,
            message: "Payment already verified",
            alreadyVerified: true,
          })
        }

        throw error
      }
    } catch (error) {
      console.log("POST /payments/checkout-verify error:", error)

      res.status(500).send({
        success: false,
        message: "Failed to verify payment",
      })
    }
  }
)

app.get("/payments/my", verifyToken, async (req, res) => {
  try {
    const email = normalizeEmail(req.user.email)

    const payments = await PaymentCollection.find({
      $or: [
        {
          userEmail: emailRegex(email),
        },
        {
          customer_email: emailRegex(email),
        },
      ],
    })
      .sort({ paidAt: -1 })
      .toArray()

    res.send({
      success: true,
      payments,
    })
  } catch (error) {
    console.log("GET /payments/my error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to fetch your payments",
    })
  }
})

app.get("/payments", verifyAdmin, async (req, res) => {
  try {
    const payments = await PaymentCollection
      .find()
      .sort({ paidAt: -1 })
      .toArray()

    res.send({
      success: true,
      payments,
    })
  } catch (error) {
    console.log("GET /payments error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to fetch payments",
    })
  }
})


// ------------------------------------------------------------
// RATINGS
// ------------------------------------------------------------
app.get("/ratings", verifyToken, async (req, res) => {
  try {
    const tuitionId = String(
      req.query.tuitionId || ""
    ).trim()

    if (tuitionId && !isValidId(tuitionId)) {
      return badRequest(res, "Invalid tuitionId")
    }

    const filter = tuitionId
      ? { tuitionId }
      : {}

    const ratings = await RatingCollection
      .find(filter)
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
      ratings: ratings.map((rating) => ({
        ...rating,
        _id: rating._id?.toString(),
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
    } = req.body || {}

    const cleanTuitionId = String(tuitionId || "").trim()
    const cleanRating = Number(rating)

    const cleanComment = typeof comment === "string"
      ? comment.trim()
      : ""

    const cleanReviewerName =
      typeof reviewerName === "string" && reviewerName.trim()
        ? reviewerName.trim().slice(0, 100)
        : "Anonymous"

    const cleanReviewerEmail = normalizeEmail(req.user.email)

    const cleanReviewerId = String(
      req.user.sub ||
      req.user.userId ||
      cleanReviewerEmail
    )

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

    const tuition = await MentorCollection.findOne({
      _id: new ObjectId(cleanTuitionId),
    })

    if (!tuition) {
      return notFound(res, "Tuition not found")
    }

    const now = new Date().toISOString()

    const result = await RatingCollection.updateOne(
      {
        tuitionId: cleanTuitionId,
        reviewerId: cleanReviewerId,
      },
      {
        $set: {
          rating: cleanRating,
          comment: cleanComment,
          reviewerName: cleanReviewerName,
          reviewerEmail: cleanReviewerEmail,
          updatedAt: now,
        },
        $setOnInsert: {
          tuitionId: cleanTuitionId,
          reviewerId: cleanReviewerId,
          createdAt: now,
        },
      },
      {
        upsert: true,
      }
    )

    res.status(result.upsertedCount > 0 ? 201 : 200).send({
      success: true,
      updated: result.upsertedCount === 0,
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
  try {
    const [
      mentors,
      students,
      tuitions,
      ratingStats,
      totalApplications,
    ] = await Promise.all([
      UserCollection.countDocuments({
        role: { $regex: /^mentor$/i },
      }),

      UserCollection.countDocuments({
        role: { $regex: /^student$/i },
      }),

      MentorCollection.countDocuments({
        approvalStatus: "approved",
        isActive: true,
      }),

      RatingCollection.aggregate([
        {
          $group: {
            _id: null,
            avgRating: { $avg: "$rating" },
            ratingCount: { $sum: 1 },
          },
        },
      ]).toArray(),

      ApplicationCollection.countDocuments(),
    ])

    const avg = Number(ratingStats[0]?.avgRating || 0)
    const ratingCount = Number(ratingStats[0]?.ratingCount || 0)

    res.send({
      mentors,
      students,
      tuitions,
      avgRating: Number(avg.toFixed(1)),
      ratingCount,
      applications: totalApplications,
    })
  } catch (error) {
    console.log("GET /stats error:", error)

    res.status(500).send({
      success: false,
      message: "Failed to fetch stats",
    })
  }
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

  if (res.headersSent) {
    return next(error)
  }

  res.status(error?.statusCode || 500).send({
    success: false,
    message: error?.statusCode
      ? error.message
      : "Internal Server Error",
  })
})

export default app