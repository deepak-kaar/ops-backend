import { connectToMongoDB } from "../../../config/connection.js";
import { ObjectId } from "mongodb";
import dotenv from "dotenv";
dotenv.config();

const EVENT_LOG_COLLECTION = "event_logs";

/**
 * Create a log entry for an event phase action (Monitor action).
 * @param {object} db - MongoDB database instance
 * @param {object} logData - { eventId, flagId, phase, attributeValues, actionType }
 */
const createEventLog = async function (db, logData) {
  try {
    const newLogId = new ObjectId();
    const logSchema = {
      _id: newLogId,
      logId: newLogId.toHexString(),
      eventId: logData.eventId,
      flagId: logData.flagId,
      phase: logData.phase,
      actionType: logData.actionType || "Monitor",
      attributeValues: logData.attributeValues || {},
      message: logData.message || "",
      timestamp: new Date(),
    };

    await db.collection(EVENT_LOG_COLLECTION).insertOne(logSchema);
    return logSchema;
  } catch (err) {
    console.error("Error creating event log:", err);
    throw err;
  }
};

/**
 * Get event logs for a specific event.
 * @param {object} db - MongoDB database instance
 * @param {string} eventId - Event ID to fetch logs for
 */
const getEventLogs = async function (db, eventId) {
  try {
    return await db
      .collection(EVENT_LOG_COLLECTION)
      .find({ eventId })
      .sort({ timestamp: -1 })
      .toArray();
  } catch (err) {
    console.error("Error fetching event logs:", err);
    throw err;
  }
};

export { createEventLog, getEventLogs };
