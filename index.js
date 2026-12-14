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


// POST http://localhost:8000/mentor-tuition-post
app.post("/mentor-tuition-post", async (req, res) => {
  const result = await MentorCollection.insertOne(req.body)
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
  const { mentorEmail, studentEmail, tuitionId, status } = req.query

  const query = {}
  if (mentorEmail) query.mentorEmail = mentorEmail
  if (studentEmail) query.studentEmail = studentEmail
  if (tuitionId) query.tuitionId = tuitionId
  if (status) query.status = status

  const result = await ApplicationCollection.find(query).toArray()
  res.send(result)
})


// PUT http://localhost:8000/tuition-apply/:id
app.put("/tuition-apply/:id", async (req, res) => {
  const { status } = req.body
  const result = await ApplicationCollection.updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status } }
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