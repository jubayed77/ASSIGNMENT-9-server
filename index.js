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

const APPLICATION_STATUSES = ["pending", "accepted", "rejected"]

/** Match a document by either its stored user id or email. */
function identityConditions(id, email, idField, emailField) {
  const conditions = []
  if (id) conditions.push({ [idField]: String(id) })
  if (email) conditions.push({ [emailField]: String(email) })
  return conditions
}


// API 1: নতুন Tuition তৈরি করবে (Mentor Form Submit)
// Method: POST
// URL: http://localhost:8000/mentor-tuition-post
// Body: { title, subject, monthlyFee, mentorName, approvalStatus: "pending", ... }

app.post("/mentor-tuition-post", async (req, res) => {
  const data = req.body
  const result = await MentorCollection.insertOne(data)
  console.log(result)
  res.send(result)
})


// API 2: সব Tuition-এর List দেখাবে (Admin Table)
// Method: GET
// URL: http://localhost:8000/mentor-tuition-post

app.get("/mentor-tuition-post", async (req, res) => {
  const result = await MentorCollection.find().toArray()
  res.send(result)
})


// API 3: নির্দিষ্ট Tuition Approve / Reject / Edit / Toggle করবে
// Method: PUT
// URL: http://localhost:8000/mentor-tuition-post/:id
// Body: { approvalStatus } (admin) or { title, monthlyFee, isActive } (mentor)

const TUITION_APPROVAL_STATUSES = ["pending", "approved", "rejected"]
const UPDATABLE_TUITION_FIELDS = [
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
  "bannerImage",
  "approvalStatus",
  "isActive",
]

app.put("/mentor-tuition-post/:id", async (req, res) => {
  const id = req.params.id

  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid tuition id" })
  }

  const body = req.body ?? {}
  const updates = {}

  for (const field of UPDATABLE_TUITION_FIELDS) {
    if (body[field] !== undefined) updates[field] = body[field]
  }

  if (updates.approvalStatus !== undefined) {
    if (!TUITION_APPROVAL_STATUSES.includes(updates.approvalStatus)) {
      return res.status(400).send({ message: "Invalid approval status" })
    }
  }

  if (updates.isActive !== undefined && typeof updates.isActive !== "boolean") {
    return res.status(400).send({ message: "isActive must be a boolean" })
  }

  if (Object.keys(updates).length === 0) {
    return res.status(400).send({ message: "No valid fields to update" })
  }

  try {
    updates.updatedAt = new Date().toISOString()

    const result = await MentorCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: updates }
    )

    if (result.matchedCount === 0) {
      return res.status(404).send({ message: "Tuition not found" })
    }

    res.send(result)
  } catch (error) {
    console.log("PUT /mentor-tuition-post error:", error)
    res.status(500).send({ message: "Could not update tuition" })
  }
})


// API: নির্দিষ্ট Tuition delete করবে
// Method: DELETE
// URL: http://localhost:8000/mentor-tuition-post/:id

app.delete("/mentor-tuition-post/:id", async (req, res) => {
  const id = req.params.id

  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid tuition id" })
  }

  try {
    const result = await MentorCollection.deleteOne({
      _id: new ObjectId(id),
    })

    if (result.deletedCount === 0) {
      return res.status(404).send({ message: "Tuition not found" })
    }

    res.send(result)
  } catch (error) {
    console.log("DELETE /mentor-tuition-post error:", error)
    res.status(500).send({ message: "Could not delete tuition" })
  }
})


// API: ডাটাবেসের সব User দেখাবে
// Method: GET
// URL: http://localhost:8000/users

app.get("/users", async (req, res) => {
  const result = await db.collection("user").find().toArray() // "users" -> "user"
  res.send(result)
})


// API: নির্দিষ্ট User delete করবে
// Method: DELETE
// URL: http://localhost:8000/users/:id

app.delete("/users/:id", async (req, res) => {
  try {
    const id = req.params.id
    const result = await db.collection("user").deleteOne({ _id: new ObjectId(id) })
    res.send(result)
  } catch (error) {
    res.status(400).send({ message: "Invalid user id" })
  }
})



async function createApplication(req, res) {
  try {
    const body = req.body ?? {}

    if (!body.studentId && !body.studentEmail) {
      return res
        .status(400)
        .send({ message: "studentId or studentEmail is required" })
    }

    const document = {
      ...body,
      status: APPLICATION_STATUSES.includes(body.status)
        ? body.status
        : "pending",
      createdAt: body.createdAt ?? new Date().toISOString(),
    }

    const result = await ApplicationCollection.insertOne(document)
    res.status(201).send({ ...result, application: document })
  } catch (error) {
    console.log("POST /applications error:", error)
    res.status(500).send({ message: "Could not create application" })
  }
}

// API: নতুন Tuition Application তৈরি করবে
// Method: POST
// URL: http://localhost:8000/applications
app.post("/applications", createApplication)

// Alias used by the tuition details page apply form.
// Method: POST
// URL: http://localhost:8000/tuition-apply
app.post("/tuition-apply", createApplication)


// API: Tuition applications (used by student + mentor overview)
// Method: GET
// URL: http://localhost:8000/applications
// Query (all optional): studentId, studentEmail, mentorId, mentorEmail,
//                        tuitionId, status
app.get("/applications", async (req, res) => {
  try {
    const {
      studentId,
      studentEmail,
      mentorId,
      mentorEmail,
      tuitionId,
      status,
    } = req.query

    const and = []

    const studentConditions = identityConditions(
      studentId,
      studentEmail,
      "studentId",
      "studentEmail"
    )
    if (studentConditions.length === 1) and.push(studentConditions[0])
    if (studentConditions.length > 1) and.push({ $or: studentConditions })

    const mentorConditions = identityConditions(
      mentorId,
      mentorEmail,
      "mentorId",
      "mentorEmail"
    )
    if (mentorConditions.length === 1) and.push(mentorConditions[0])
    if (mentorConditions.length > 1) and.push({ $or: mentorConditions })

    if (tuitionId) and.push({ tuitionId: String(tuitionId) })
    if (status) and.push({ status: String(status) })

    const filter = and.length > 0 ? { $and: and } : {}
    const result = await ApplicationCollection.find(filter)
      .sort({ createdAt: -1 })
      .toArray()

    res.send(result)
  } catch (error) {
    console.log("GET /applications error:", error)
    res.status(500).send({ message: "Could not load applications" })
  }
})


// Method: PUT
// URL: http://localhost:8000/applications/:id
app.put("/applications/:id", async (req, res) => {
  const { status } = req.body ?? {}

  if (!APPLICATION_STATUSES.includes(status)) {
    return res.status(400).send({ message: "Invalid application status" })
  }

  try {
    const result = await ApplicationCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { status, updatedAt: new Date().toISOString() } }
    )

    if (result.matchedCount === 0) {
      return res.status(404).send({ message: "Application not found" })
    }

    res.send(result)
  } catch (error) {
    res.status(400).send({ message: "Invalid application id" })
  }
})


// API 4: Server Check
// Method: GET
// URL: http://localhost:8000/

app.get("/", (req, res) => {
  res.send({ message: "Server is running fine" })
})


// http://localhost:8000

app.listen(PORT, () => {
  console.log(`Server is running at ${PORT}`)
})