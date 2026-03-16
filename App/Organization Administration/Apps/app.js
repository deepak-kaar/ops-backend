import { connectToMongoDB } from "../../../config/connection.js";
import { ObjectId } from "mongodb";
import dotenv from "dotenv";
dotenv.config();

const MAX_IMAGE_SIZE = 1 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

const parseMultipart = async (req) => {
  const contentType = req.headers["content-type"] || "";
  const boundaryMatch = contentType.match(/boundary=([^;]+)/i);
  if (!boundaryMatch) {
    throw new Error("Invalid multipart/form-data request");
  }

  const boundary = `--${boundaryMatch[1]}`;
  const chunks = [];
  let totalSize = 0;
  const maxBodySize = MAX_IMAGE_SIZE + 256 * 1024;

  for await (const chunk of req) {
    totalSize += chunk.length;
    if (totalSize > maxBodySize) {
      throw new Error("File too large");
    }
    chunks.push(chunk);
  }

  const bodyBuffer = Buffer.concat(chunks);
  const parts = bodyBuffer.toString("binary").split(boundary);

  const fields = {};
  let file = null;

  for (const rawPart of parts) {
    if (!rawPart || rawPart === "--\r\n" || rawPart === "--") continue;

    const part = rawPart.replace(/^\r\n/, "").replace(/\r\n--$/, "");
    const headerEndIndex = part.indexOf("\r\n\r\n");
    if (headerEndIndex === -1) continue;

    const headerText = part.slice(0, headerEndIndex);
    const bodyBinary = part.slice(headerEndIndex + 4, part.length - 2); // strip trailing \r\n

    const headers = headerText.split("\r\n");
    const disposition = headers.find((h) => h.toLowerCase().startsWith("content-disposition"));
    if (!disposition) continue;

    const nameMatch = disposition.match(/name="([^"]+)"/i);
    if (!nameMatch) continue;

    const fieldName = nameMatch[1];
    const filenameMatch = disposition.match(/filename="([^"]*)"/i);
    const contentTypeHeader = headers.find((h) => h.toLowerCase().startsWith("content-type"));
    const mimeType = contentTypeHeader ? contentTypeHeader.split(":")[1].trim() : null;

    if (filenameMatch) {
      if (fieldName !== "appLogo") continue;

      if (!mimeType || !ALLOWED_IMAGE_TYPES.has(mimeType)) {
        throw new Error("Only PNG, JPG and WEBP images are allowed");
      }

      const fileBuffer = Buffer.from(bodyBinary, "binary");
      if (fileBuffer.length > MAX_IMAGE_SIZE) {
        throw new Error("File too large");
      }

      file = {
        buffer: fileBuffer,
        originalname: filenameMatch[1],
        mimetype: mimeType,
      };
    } else {
      fields[fieldName] = Buffer.from(bodyBinary, "binary").toString("utf8");
    }
  }

  return { fields, file };
};

const getLogoBuffer = (value) => {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (value?.buffer && Buffer.isBuffer(value.buffer)) return value.buffer;
  if (value?.type === "Buffer" && Array.isArray(value.data)) return Buffer.from(value.data);
  return null;
};

const serializeApp = (app) => {
  if (!app) return app;

  const serializedApp = { ...app };
  const logoBuffer = getLogoBuffer(serializedApp.appLogo);

  if (logoBuffer) {
    const base64 = logoBuffer.toString("base64");
    serializedApp.appLogo = base64;
    serializedApp.appLogoDataUrl = `data:${serializedApp.appLogoType || "image/png"};base64,${base64}`;
  } else {
    serializedApp.appLogo = null;
    serializedApp.appLogoDataUrl = null;
  }

  return serializedApp;
};

const toValidDate = (value, fallback = new Date()) => {
  const d = value ? new Date(value) : fallback;
  return Number.isNaN(d.getTime()) ? fallback : d;
};

const post_app = async function (req, res, next) {
  try {
    const { fields, file } = await parseMultipart(req);

    const db = await connectToMongoDB();
    const appsCollectionName = process.env.APPS_COLLECTION;
    const newObjectId = new ObjectId();

    const appSchema = {
      _id: newObjectId,
      appId: newObjectId.toHexString(),
      appName: fields.appName,
      appDescription: fields.appDescription,
      appClassification: fields.appClassification,
      adminRole: fields.adminRole,
      appOwner: fields.appOwner,
      appContact: fields.appContact,
      appLogo: file ? file.buffer : null,
      appLogoName: file ? file.originalname : null,
      appLogoType: file ? file.mimetype : null,
      appStatus: "active",
      createdOn: new Date(),
      modifiedBy: null,
      modifiedOn: null,
      deletedBy: null,
      deletedOn: null
    };

    await db.collection(appsCollectionName).insertOne(appSchema);

    return res.json({
      token: "200",
      response: "Successfully created in database",
      app: serializeApp(appSchema),
    });
  } catch (err) {
    console.error("Error creating app:", err);
    return res.status(400).json({
      token: "400",
      response: err.message || "Failed to upload file",
    });
  }
};

const get_app = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const appsCollectionName = process.env.APPS_COLLECTION;

    const result = await db.collection(appsCollectionName).find().toArray();

    if (result.length > 0) {
      return res.json({
        token: "200",
        apps: result.map(serializeApp),
      });
    } else {
      return res.status(404).json({
        token: "404",
        response: "Apps not found",
      });
    }
  } catch (err) {
    console.error("Error fetching data from MongoDB:", err);
    return res.status(500).json({
      token: "500",
      response: "Error fetching data from MongoDB",
      error: err.message,
    });
  }
};

const get_app_ID = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const collectionName = process.env.APPS_COLLECTION;
    const appId = req.params.id;

    if (!ObjectId.isValid(appId)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid appId",
      });
    }

    const appJson = await db.collection(collectionName).findOne({ appId });

    if (appJson) {
      return res.status(200).json({
        token: "200",
        response: "Successfully fetched app data",
        appJson: serializeApp(appJson),
      });
    } else {
      return res.status(404).json({
        token: "404",
        response: "No app found for this Id",
      });
    }
  } catch (err) {
    console.error("Error fetching appJson:", err);
    return res.status(500).json({
      token: "500",
      response: "Error fetching appJson",
      error: err.message,
    });
  }
};

const update_app = async function (req, res, next) {
  try {
    const { fields, file } = await parseMultipart(req);

    const db = await connectToMongoDB();
    const collectionName = process.env.APPS_COLLECTION;
    const { appId } = fields;
    const removeLogo = String(fields.removeLogo || "").toLowerCase() === "true";

    if (!appId || !ObjectId.isValid(appId)) {
      return res.status(400).json({
        token: "400",
        response: "Valid appId is required",
      });
    }

    const existingApp = await db.collection(collectionName).findOne({ appId });

    if (!existingApp) {
      return res.status(404).json({
        token: "404",
        response: "No record found with the provided appId",
      });
    }

    const updatedApp = {
      appName: fields.appName || existingApp.appName,
      appDescription: fields.appDescription || existingApp.appDescription,
      appClassification: fields.appClassification || existingApp.appClassification,
      adminRole: fields.adminRole || existingApp.adminRole,
      appOwner: fields.appOwner || existingApp.appOwner,
      appContact: fields.appContact || existingApp.appContact,
      appStatus: fields.appStatus || existingApp.appStatus,
      appLogo: removeLogo
        ? null
        : file
          ? file.buffer
          : existingApp.appLogo,
      appLogoName: removeLogo
        ? null
        : file
          ? file.originalname
          : existingApp.appLogoName,
      appLogoType: removeLogo
        ? null
        : file
          ? file.mimetype
          : existingApp.appLogoType,
      modifiedBy: fields.modifiedBy || "system",
      modifiedOn: toValidDate(fields.modifiedOn),
    };

    await db.collection(collectionName).updateOne({ appId }, { $set: updatedApp });

    return res.json({
      token: "200",
      response: "Successfully updated",
      updatedApp: serializeApp({ ...existingApp, ...updatedApp }),
    });
  } catch (err) {
    console.error("Error while updating:", err);
    return res.status(400).json({
      token: "400",
      response: err.message || "Failed to upload file",
    });
  }
};

const delete_app = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const appsCollectionName = process.env.APPS_COLLECTION;
    const orgsCollectionName = process.env.ORGANIZATION_COLLECTION;

    const appId = req.params.id;

    if (!ObjectId.isValid(appId)) {
      return res.status(400).json({ token: "400", response: "Invalid ID format" });
    }


    // Step 1: Check if appId exists in org or nested dataAccess
    const isAppInUse = await db.collection(orgsCollectionName).findOne({
      $or: [
        { appId: appId },
        { "dataAccess.appId": appId },
        { "dataAccess.dataAccess.appId": appId } // handles 2-level deep nesting
      ]
    });

    if (isAppInUse) {
      return res.status(409).json({
        token: "409",
        response: "App is in use by one or more organizations. Cannot delete.",
      });
    }

    // Step 2: Update appStatus to false (soft delete)
    const updateResult = await db.collection(appsCollectionName).updateOne(
      { appId: appId },
      { $set: { appStatus: "inactive" } }
    );


    if (updateResult.modifiedCount === 1) {
      return res.json({ token: "200", appId, response: "App marked as inactive (soft deleted)" });
    } else {
      return res.status(404).json({ token: "404", response: "App not found or already inactive" });
    }
  } catch (err) {
    console.error("Error updating app in MongoDB:", err);
    return res.status(500).json({
      token: "500",
      response: "Error updating app in MongoDB",
      error: err.message,
    });
  }
};


// Added by Rangararao for frequency admin

/**
 * Creates a new frequency document in the MongoDB collection.
 *
 * @param {import('express').Request} req - The Express request object.
 * @param {import('express').Response} res - The Express response object.
 * @returns {Promise<void>} Sends a JSON response indicating success or failure.
 */
const create_freq = async (req, res) => {
  try {
    const { appId, frequencyName, frequencyType, frequencyDescription, superType, duration, startTime } = req.body;

    // Validate required fields
    if (!appId) {
      return res.status(422).json({
        token: "422",
        response: "Mandatory fields are missing",
      });
    }

    const db = await connectToMongoDB();
    const frequencyCollection = 'Frequency';

    const newObjectId = new ObjectId();

    const frequencySchema = {
      _id: newObjectId,
      frequencyId: newObjectId.toHexString(),
      frequencyName: frequencyName || '',
      frequencyType: frequencyType || '',
      frequencyDescription: frequencyDescription || '',
      superType: superType || '',
      duration: duration || '',
      startTime: startTime || '',
      appId,
      createdBy: 'goparx0b',
      modifiedBy: null,
      modifiedOn: new Date(),
      createdOn: new Date(),
    };

    await db.collection(frequencyCollection).insertOne(frequencySchema);

    return res.status(201).json({
      token: "201",
      appId,
      response: "Frequency created successfully",
    });
  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Error creating frequency",
      error: err.message,
    });
  }
};

/**
 * Fetches the list of frequencies from the MongoDB collection based on application Id.
 *
 * @param {import('express').Request} req - The Express request object.
 * @param {import('express').Response} res - The Express response object.
 * @returns {Promise<void>} Sends a JSON response indicating success or failure.
 */
const get_freqs = async function (req, res) {
  try {
    const appId = req.body.appId;
    if (!appId) {
      return res.status(422).json({
        token: "422",
        response: "Application Id is mandatory",
      });
    }
    const db = await connectToMongoDB();
    const freqsCollectionName = 'Frequency';

    const result = await db.collection(freqsCollectionName).find({ appId: appId }).toArray();

    if (result.length > 0) {
      return res.json({ token: "200", freqs: result });
    } else {
      return res.status(404).json({ token: "404", response: "Frequency not found" });
    }


  } catch (err) {
    console.error("Error fetching frequencies:", err);
    return res.status(500).json({
      token: "500",
      response: "Error fetching data from MongoDB",
      error: err.message,
    });
  }
};


/**
 * gets frequency details document from the MongoDB collection based on frequency Id.
 *
 * @param {import('express').Request} req - The Express request object.
 * @param {import('express').Response} res - The Express response object.
 * @returns {Promise<void>} Sends a JSON response indicating success or failure.
 */
const get_freq_id = async (req, res) => {
  try {
    const db = await connectToMongoDB();
    const CollectionName = 'Frequency';
    const freqId = req.params.id;

    if (!ObjectId.isValid(freqId)) {
      return res.status(400).json({ token: "400", response: "Invalid Frequency Id" });
    }

    const frequency = await db.collection(CollectionName).findOne({ frequencyId: freqId });

    if (frequency) {
      return res.status(200).json({
        token: "200",
        response: "Successfully fetched frequency data",
        frequency,
      });
    } else {
      return res.status(404).json({ token: "404", response: "No frequency found for this Id" });
    }
  } catch (err) {
    console.error("Error fetching appJson:", err);
    return res.status(500).json({
      token: "500",
      response: "Error fetching frequency",
      error: err.message,
    });
  }
}


/**
 * Updates frequency details document in the MongoDB collection based on frequency Id.
 * @param {import('express').Request} req - The Express request object.
 * @param {import('express').Response} res - The Express response object.
 * @returns {Promise<void>} Sends a JSON response indicating success or failure.
 */
const update_freq = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const CollectionName = 'Frequency';
    const { freqId, appId, frequencyName, frequencyType, frequencyDescription } = req.body;

    if (!freqId || !ObjectId.isValid(freqId)) {
      return res.status(400).json({
        token: "400",
        response: "Valid Frequency Id is required",
      });
    }

    const existingFreq = await db.collection(CollectionName).findOne({ frequencyId: freqId });
    if (!existingFreq) {
      return res.status(404).json({
        token: "404",
        response: "No record found with the provided appId",
      });
    }

    const frequencySchema = {
      frequencyName: frequencyName || '',
      frequencyType: frequencyType || '',
      frequencyDescription: frequencyDescription || '',
      appId,
      modifiedBy: 'goparx0b',
      modifiedOn: new Date(),
    };

    await db.collection(CollectionName).updateOne({ frequencyId: freqId }, { $set: frequencySchema });
    return res.json({ token: "200", response: "Successfully updated", frequencySchema });
  } catch (err) {
    console.error("Error while updating:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to update",
      error: err.message,
    });
  }
};

/**
 * deletes frequency details document from the MongoDB collection based on frequency Id.
 *
 * @param {import('express').Request} req - The Express request object.
 * @param {import('express').Response} res - The Express response object.
 * @returns {Promise<void>} Sends a JSON response indicating success or failure.
 */
const delete_freq = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const collectionName = 'Frequency';

    const id = req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ token: "400", response: "Invalid ID format" });
    }

    const result = await db.collection(collectionName).deleteOne({ _id: new ObjectId(id) });

    if (result.deletedCount === 1) {
      return res.json({ token: "200", id, response: "Frequency deleted successfully" });
    } else {
      return res.status(404).json({ token: "404", response: "Frequency not found" });
    }
  } catch (err) {
    console.error("Error deleting Frequency:", err);
    return res.status(500).json({
      token: "500",
      response: "Error deleting Frequency",
      error: err.message,
    });
  }
};


export default { post_app, get_app, get_app_ID, update_app, delete_app, create_freq, get_freqs, get_freq_id, update_freq, delete_freq };
