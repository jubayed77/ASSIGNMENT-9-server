import express from "express"
import { MongoClient, ObjectId } from "mongodb"
import "dotenv/config"
import cors from "cors"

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

// Free plan limits
const FREE_MENTOR_POST_LIMIT = 16
const FREE_STUDENT_BOOKMARK_LIMIT = 2

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

// Shared filter builder for applications
async function buildApplicationFilter(queryParams) {
  const { mentorEmail, studentEmail, tuitionId, status, mentorId, studentId } = queryParams
  const and = []

  // 1. Student filter (email OR id)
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

  // 2. Mentor filter (mentorEmail OR mentorId OR mentor's tuitionIds)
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

    // Find all tuitions posted by this mentor, then match applications by tuitionId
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

  // 3. Other filters
  if (tuitionId) and.push({ tuitionId: String(tuitionId) })
  if (status) and.push({ status: String(status) })

  return and.length > 0 ? { $and: and } : {}
}


// ============================================
// POST /mentor-tuition-post  (UPDATED: 16 post limit for free mentor)
// ============================================
app.post("/mentor-tuition-post", async (req, res) => {
  const mentorEmail = req.body.tutorEmail || req.body.mentorEmail || req.body.email

  if (mentorEmail) {
    const user = await db.collection("user").findOne({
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


// GET http://localhost:8000/mentor-tuition-post
app.get("/mentor-tuition-post", async (req, res) => {
  const result = await MentorCollection.find().toArray()
  res.send(result)
})


// PUT http://localhost:8000/mentor-tuition-post/:id
app.put("/mentor-tuition-post/:id", async (req, res) => {
  const result = await MentorCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: req.body }
  )
  res.send(result)
})


// DELETE http://localhost:8000/mentor-tuition-post/:id
app.delete("/mentor-tuition-post/:id", async (req, res) => {
  const result = await MentorCollection.deleteOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})


// ============================================
// BOOKMARK APIs (NEW: 2 bookmark limit for free student)
// ============================================

// POST http://localhost:8000/bookmarks
// body: { studentEmail, tuitionId }
app.post("/bookmarks", async (req, res) => {
  const { studentEmail, tuitionId } = req.body

  const user = await db.collection("user").findOne({
    email: { $regex: `^${escapeRegex(String(studentEmail).trim())}$`, $options: "i" },
  })

  const plan = user?.plan || "free"
  const existing = Array.isArray(user?.bookmarkedTuitions) ? user.bookmarkedTuitions : []

  // Already bookmarked
  if (existing.includes(String(tuitionId))) {
    return res.send({ success: true, message: "Already bookmarked", bookmarks: existing })
  }

  // Free plan limit check
  if (plan !== "pro" && existing.length >= FREE_STUDENT_BOOKMARK_LIMIT) {
    return res.status(403).send({
      success: false,
      message: `Free plan limit reached (${existing.length}/${FREE_STUDENT_BOOKMARK_LIMIT}). Upgrade to Pro for unlimited bookmarks.`,
    })
  }

  await db.collection("user").updateOne(
    { _id: user._id },
    { $addToSet: { bookmarkedTuitions: String(tuitionId) } }
  )

  res.send({ success: true, message: "Bookmarked successfully" })
})


// GET http://localhost:8000/bookmarks?studentEmail=...
app.get("/bookmarks", async (req, res) => {
  const { studentEmail } = req.query

  const user = await db.collection("user").findOne({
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


// DELETE http://localhost:8000/bookmarks?studentEmail=...&tuitionId=...
app.delete("/bookmarks", async (req, res) => {
  const studentEmail = req.query.studentEmail || req.body.studentEmail
  const tuitionId = req.query.tuitionId || req.body.tuitionId

  await db.collection("user").updateOne(
    { email: { $regex: `^${escapeRegex(String(studentEmail).trim())}$`, $options: "i" } },
    { $pull: { bookmarkedTuitions: String(tuitionId) } }
  )

  res.send({ success: true, message: "Bookmark removed" })
})


// GET http://localhost:8000/users
app.get("/users", async (req, res) => {
  const result = await db.collection("user").find().toArray()
  res.send(result)
})


// DELETE http://localhost:8000/users/:id
app.delete("/users/:id", async (req, res) => {
  const result = await db.collection("user").deleteOne({
    _id: new ObjectId(req.params.id),
  })
  res.send(result)
})


// POST http://localhost:8000/tuition-apply
app.post("/tuition-apply", async (req, res) => {
  const data = {
    ...req.body,
    status: "pending",
    createdAt: new Date().toISOString(),
  }
  const result = await ApplicationCollection.insertOne(data)
  res.send(result)
})


// GET http://localhost:8000/tuition-apply
app.get("/tuition-apply", async (req, res) => {
  const filter = await buildApplicationFilter(req.query)
  const result = await ApplicationCollection.find(filter)
    .sort({ createdAt: -1 })
    .toArray()
  res.send(result)
})


// PUT http://localhost:8000/tuition-apply/:id
app.put("/tuition-apply/:id", async (req, res) => {
  const { status } = req.body
  const result = await ApplicationCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status, updatedAt: new Date().toISOString() } }
  )
  res.send(result)
})


// DELETE http://localhost:8000/tuition-apply/:id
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


// GET http://localhost:8000/
app.get("/", (req, res) => {
  res.send({ message: "Server is running fine" })
})


// http://localhost:8000
app.listen(PORT, () => {
  console.log(`Server is running at ${PORT}`)
})