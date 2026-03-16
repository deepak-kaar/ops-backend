import { connectToMongoDB } from "../../../config/connection.js";
import { ObjectId } from "mongodb";
import dotenv from "dotenv";
dotenv.config();

/**
 * Create a new event with flag-based phase configuration.
 * Schema: { eventName, eventDescription, flagID, eventStart, eventOngoing, eventEnd, isActive, ... }
 * Each phase (eventStart/eventOngoing/eventEnd) has: { actionTypes: [String], notificationTemplateId?, workflowId? }
 */
const post_event = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const eventCollectionName = process.env.EVENT_COLLECTION;
    const flagCollectionName = process.env.FLAG_COLLECTION;

    const newEventObjectId = new ObjectId();
    const eventId = newEventObjectId.toHexString();

    const { eventName, eventDescription, flagID, eventStart, eventOngoing, eventEnd } = req.body;

    if (!eventName || eventName.trim() === "") {
      return res.status(400).json({
        token: "400",
        response: "eventName is required and cannot be empty",
      });
    }

    if (!flagID || flagID.trim() === "") {
      return res.status(400).json({
        token: "400",
        response: "flagID is required",
      });
    }

    // Validate flag exists
    const flagExists = await db.collection(flagCollectionName).findOne({ flagId: flagID });
    if (!flagExists) {
      return res.status(400).json({
        token: "400",
        response: "Flag with the provided flagID does not exist",
      });
    }

    const existingEvent = await db
      .collection(eventCollectionName)
      .findOne({ eventName });
    if (existingEvent) {
      return res.status(400).json({
        token: "400",
        response: "Event with the provided eventName already exists",
      });
    }

    const eventSchema = {
      _id: newEventObjectId,
      eventId,
      eventName: eventName,
      eventDescription: eventDescription || "",
      flagID: flagID,
      eventStart: eventStart || {},
      eventOngoing: eventOngoing || {},
      eventEnd: eventEnd || {},
      isActive: false,
      eventLevel: req.body.eventLevel || "",
      eventLevelName: req.body.eventLevelName || "",
      eventOrgLevel: req.body.eventOrgLevel || "",
      createdOn: new Date(),
      updatedOn: new Date(),
    };

    await db.collection(eventCollectionName).insertOne(eventSchema);

    return res.json({
      token: "200",
      response: "Successfully created event in database",
      event: eventSchema,
    });
  } catch (err) {
    console.error("Error creating event:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to create event",
      error: err.message,
    });
  }
};

/**
 * Get all events with populated flag details.
 */
const get_event = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const eventCollectionName = process.env.EVENT_COLLECTION;
    const flagCollectionName = process.env.FLAG_COLLECTION;

    let filters = {};
    const appId = req.body.appId;
    const orgId = req.body.orgId;

    filters = {
      ...(appId && { eventLevelName: appId }),
      ...(orgId && { eventOrgLevel: orgId }),
      ...(!appId && !orgId && { eventLevel: "Opsinsight" }),
    };

    const events = await db
      .collection(eventCollectionName)
      .find()
      .sort({ createdOn: -1 })
      .toArray();

    // Populate flag details for each event
    const flagIds = [...new Set(events.map((e) => e.flagID).filter(Boolean))];
    const flags = flagIds.length > 0
      ? await db.collection(flagCollectionName).find({ flagId: { $in: flagIds } }).toArray()
      : [];
    const flagMap = {};
    flags.forEach((f) => { flagMap[f.flagId] = f; });

    const populatedEvents = events.map((event) => {
      const flag = flagMap[event.flagID] || null;
      return {
        ...event,
        flagName: flag?.flagName || "",
        flagSeverity: flag?.flagSeverity || "",
        flagDesc: flag?.flagDesc || "",
      };
    });

    return res.json({ token: "200", Events: populatedEvents });
  } catch (err) {
    console.error("Error fetching events:", err);
    return res.status(500).json({
      error: "Error fetching events",
      details: err.message,
    });
  }
};

/**
 * Get a single event by ID with populated flag and notification template details.
 */
const get_event_ID = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const eventCollectionName = process.env.EVENT_COLLECTION;
    const flagCollectionName = process.env.FLAG_COLLECTION;
    const notificationCollectionName = process.env.NOTIFICATION_COLLECTION;

    const eventId = req.params.id;

    if (!eventId) {
      return res.status(400).json({ error: "Invalid eventId" });
    }

    const event = await db.collection(eventCollectionName).findOne({ eventId: eventId });

    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    // Populate flag details
    if (event.flagID) {
      const flag = await db.collection(flagCollectionName).findOne({ flagId: event.flagID });
      if (flag) {
        event.flagName = flag.flagName;
        event.flagSeverity = flag.flagSeverity;
        event.flagDesc = flag.flagDesc;
        event.flagVariables = flag.flagVariables;
        event.flagExpressions = flag.flagExpressions;
      }
    }

    // Populate notification template details for each phase
    const populatePhaseNotification = async (phaseTasks) => {
      if (!Array.isArray(phaseTasks)) return;
      for (const task of phaseTasks) {
        if (task.activityType === "Notification" && task.templateId) {
          const template = await db.collection(notificationCollectionName).findOne({
            notificationId: task.templateId,
          });
          if (template) {
            task.notificationTemplateName = template.notificationName;
            task.notificationTemplateBody = template.notificationBody;
          }
        }
      }
    };

    if (event.eventStart) await populatePhaseNotification(event.eventStart);
    if (event.eventOngoing) await populatePhaseNotification(event.eventOngoing);
    if (event.eventEnd) await populatePhaseNotification(event.eventEnd);

    return res.status(200).json({
      token: "200",
      response: "Successfully fetched event",
      Event: event,
    });
  } catch (err) {
    console.error("Error fetching event:", err);
    return res.status(500).json({
      error: "Error fetching event",
      details: err.message,
    });
  }
};

/**
 * Update an existing event.
 */
const update_event = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const eventCollectionName = process.env.EVENT_COLLECTION;
    const flagCollectionName = process.env.FLAG_COLLECTION;

    const { eventId, eventName, eventDescription, flagID, eventStart, eventOngoing, eventEnd } = req.body;

    if (!eventId || eventId.trim() === "") {
      return res.status(400).json({
        token: "400",
        response: "eventId is required and cannot be empty",
      });
    }

    const existingEvent = await db
      .collection(eventCollectionName)
      .findOne({ eventId });
    if (!existingEvent) {
      return res.status(404).json({
        token: "404",
        response: "Event not found with the provided eventId",
      });
    }

    // Validate flag if provided
    if (flagID) {
      const flagExists = await db.collection(flagCollectionName).findOne({ flagId: flagID });
      if (!flagExists) {
        return res.status(400).json({
          token: "400",
          response: "Flag with the provided flagID does not exist",
        });
      }
    }

    const updatedEvent = {
      eventName: eventName || existingEvent.eventName,
      eventDescription: eventDescription !== undefined ? eventDescription : existingEvent.eventDescription,
      flagID: flagID || existingEvent.flagID,
      eventStart: eventStart !== undefined ? eventStart : existingEvent.eventStart,
      eventOngoing: eventOngoing !== undefined ? eventOngoing : existingEvent.eventOngoing,
      eventEnd: eventEnd !== undefined ? eventEnd : existingEvent.eventEnd,
      updatedOn: new Date(),
    };

    await db
      .collection(eventCollectionName)
      .updateOne({ eventId }, { $set: updatedEvent });

    return res.json({
      token: "200",
      response: "Successfully updated event",
      updatedEvent,
    });
  } catch (err) {
    console.error("Error updating event:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to update event",
      error: err.message,
    });
  }
};

/**
 * Delete an event by its _id.
 */
const delete_event = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const collectionName = process.env.EVENT_COLLECTION;

    const id = req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ token: "400", response: "Invalid ID format" });
    }

    const result = await db.collection(collectionName).deleteOne({ _id: new ObjectId(id) });

    if (result.deletedCount === 1) {
      return res.json({ token: "200", id, response: "Event deleted successfully" });
    } else {
      return res.status(404).json({ token: "404", response: "Event not found" });
    }
  } catch (err) {
    console.error("Error deleting from MongoDB:", err);
    return res.status(500).json({
      token: "500",
      response: "Error deleting from MongoDB",
      error: err.message,
    });
  }
};

/**
 * Get all active events.
 */
const get_active_events = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const eventCollectionName = process.env.EVENT_COLLECTION;
    const notificationCollectionName = process.env.NOTIFICATION_COLLECTION;

    const events = await db
      .collection(eventCollectionName)
      .find({ isActive: true })
      .toArray();

    // Populate flag details and template IDs if needed
    for (const event of events) {
      if (event.eventStart && event.eventStart.notificationTemplateId) {
        const template = await db.collection(notificationCollectionName).findOne({ _id: new ObjectId(event.eventStart.notificationTemplateId) });
        if (template) event.eventStart.notificationTemplateName = template.notificationName || template.name;
      }
      if (event.eventOngoing && event.eventOngoing.notificationTemplateId) {
        const template = await db.collection(notificationCollectionName).findOne({ _id: new ObjectId(event.eventOngoing.notificationTemplateId) });
        if (template) event.eventOngoing.notificationTemplateName = template.notificationName || template.name;
      }
      if (event.eventEnd && event.eventEnd.notificationTemplateId) {
        const template = await db.collection(notificationCollectionName).findOne({ _id: new ObjectId(event.eventEnd.notificationTemplateId) });
        if (template) event.eventEnd.notificationTemplateName = template.notificationName || template.name;
      }
    }

    return res.json({ token: "200", Events: events });
  } catch (err) {
    console.error("Error fetching active events:", err);
    return res.status(500).json({
      error: "Error fetching active events",
      details: err.message,
    });
  }
};

/**
 * Get event logs for a specific event.
 */
const get_event_logs = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const eventId = req.params.id;

    if (!eventId) {
      return res.status(400).json({ error: "eventId param is required" });
    }

    const { getEventLogs } = await import("./event_log.js");
    const logs = await getEventLogs(db, eventId);

    return res.json({ token: "200", logs });
  } catch (err) {
    console.error("Error fetching event logs:", err);
    return res.status(500).json({
      error: "Error fetching event logs",
      details: err.message,
    });
  }
};

export default { post_event, get_event, get_event_ID, update_event, delete_event, get_active_events, get_event_logs };
