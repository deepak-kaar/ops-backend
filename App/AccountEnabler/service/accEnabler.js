import { connectToMongoDB } from "../../../config/connection.js";
import { ObjectId } from "mongodb";

async function getAllUserEnablers(req, res) {
  try {
    const db = await connectToMongoDB();

    const collectionName = process.env.ACCOUNT_ENABLER;

    const collection = db.collection(collectionName);

    const result = await collection.find().toArray();

    return res.status(200).json({
      token: "200",
      response: "Successfully fetched user enablers",
      data: result,
    });
  } catch (error) {
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch user enablers",
      error: error.message,
    });
  }
}

async function getRoles(req, res) {
  try {
    const db = await connectToMongoDB();
    const rolesCollection = db.collection(process.env.ROLES_COLLECTION);

    const roles = await rolesCollection
      .find({}, { projection: { _id: 1, roleName: 1, roleId: 1, hierarchyLevel: 1 } })
      .toArray();

    return res.status(200).json({
      token: "200",
      response: "Successfully fetched roles",
      data: roles
    });

  } catch (error) {
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch roles",
      error: error.message
    });
  }
}

async function updateRoleHierarchy(req, res) {
  try {
    const db = await connectToMongoDB();
    const rolesCollection = db.collection(process.env.ROLES_COLLECTION);

    const id = req.params.id;
    const { hierarchyLevel } = req.body;

    if (!id) {
      return res.status(400).json({
        token: "400",
        response: "ID is required"
      });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid _id format"
      });
    }

    if (hierarchyLevel === undefined) {
      return res.status(400).json({
        token: "400",
        response: "hierarchyLevel is required"
      });
    }

    let parsedHierarchy = hierarchyLevel;
    if (parsedHierarchy === '' || parsedHierarchy === null) {
      parsedHierarchy = null;
    } else {
      parsedHierarchy = Number(parsedHierarchy);
      if (!Number.isFinite(parsedHierarchy)) {
        return res.status(400).json({
          token: "400",
          response: "hierarchyLevel must be a number"
        });
      }
    }

    const objectId = new ObjectId(id);
    const existing = await rolesCollection.findOne({ _id: objectId });

    if (!existing) {
      return res.status(404).json({
        token: "404",
        response: "Role not found"
      });
    }

    await rolesCollection.updateOne(
      { _id: objectId },
      {
        $set: {
          hierarchyLevel: parsedHierarchy,
          modifiedOn: new Date()
        }
      }
    );

    return res.status(200).json({
      token: "200",
      response: "Role hierarchy updated successfully",
      data: { ...existing, hierarchyLevel: parsedHierarchy }
    });
  } catch (error) {
    return res.status(500).json({
      token: "500",
      response: "Failed to update role hierarchy",
      error: error.message
    });
  }
}

async function getAllRoles(req, res) {
  try {
    const db = await connectToMongoDB();
    const rolesCollection = db.collection(process.env.ROLES_COLLECTION);

    const roles = await rolesCollection
      .find({}, { projection: { _id: 1, roleName: 1, roleId: 1, hierarchyLevel: 1, modifiedOn: 1 } })
      .toArray();

    return res.status(200).json({
      token: "200",
      response: "Successfully fetched all roles",
      data: roles
    });

  } catch (error) {
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch roles",
      error: error.message
    });
  }
}


async function getUserEnablersById(req, res) {
  try {
    const db = await connectToMongoDB();

    const collectionName = process.env.ACCOUNT_ENABLER;

    const id = req.params.id;


    if (!id) {
      return res.status(400).json({
        token: "400",
        response: "ID is required"
      });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid _id format"
      });
    }

    const objectId = new ObjectId(id);

    let projection = {};

    const result = await db.collection(collectionName).findOne({
      _id: objectId
    }, { projection });

    if (result) {
      return res.status(200).json({
        token: "200",
        response: "Successfully fetched record",
        data: result
      });
    } else {
      return res.status(404).json({
        token: "404",
        response: "Record not found"
      });
    }
  } catch (error) {
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch user enablers",
      error: error.message,
    });
  }
}

async function createUserEnabler(req, res) {
  try {
    const newData = req.body;

    if (!newData || Object.keys(newData).length === 0) {
      return res.status(400).json({
        token: "400",
        response: "Request body is empty. Please send valid data.",
      });
    }

    if (!newData.duration) {
      return res.status(400).json({
        token: "400",
        response: "Duration is required."
      });
    }

    const db = await connectToMongoDB();
    const collection = db.collection(process.env.ACCOUNT_ENABLER);

    const now = new Date();

    // duration is assumed to be HOURS
    const hours = Number(newData.duration);

    if (!Number.isFinite(hours) || hours <= 0) {
      return res.status(400).json({
        token: "400",
        response: "Invalid duration (must be positive number of hours)",
      });
    }

    const expiresAt = new Date(now.getTime() + hours * 60 * 60 * 1000);

    const record = {
      ...newData,
      duration: hours,
      isActive: true,
      createdAt: now,
      expiresAt
    };

    const result = await collection.insertOne(record);

    return res.status(201).json({
      token: "201",
      response: "User enabler created successfully",
      id: result.insertedId,
      data: record,
    });

  } catch (error) {
    return res.status(500).json({
      token: "500",
      response: "Failed to create user enabler",
      error: error.message,
    });
  }
}

const putUserEnablerById = async function (req, res) {
  try {
    const db = await connectToMongoDB();
    const col = db.collection(process.env.ACCOUNT_ENABLER);

    const id = req.params.id;
    const updateData = req.body;

    if (!id) {
      return res.status(400).json({ token: "400", response: "ID is required" });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ token: "400", response: "Invalid _id format" });
    }

    if (!updateData || Object.keys(updateData).length === 0) {
      return res.status(400).json({ token: "400", response: "At least one field should be provided" });
    }

    const objectId = new ObjectId(id);
    const existing = await col.findOne({ _id: objectId });

    if (!existing) {
      return res.status(404).json({
        token: "404",
        response: "Record not found"
      });
    }

    // -------------------------------------------------------------------
    // 🚀 Automatic Reactivation Logic (based on isActive toggle in UI)
    // -------------------------------------------------------------------
    const wasInactive = existing.isActive === false;
    const nowActive = updateData.isActive === true;

    if (wasInactive && nowActive) {
      // Reactivation triggered
      const now = new Date();

      // Duration is sent as "2", "3", "5", "7" (minutes)
      const durationMinutes = parseInt(updateData.duration);

      if (isNaN(durationMinutes) || durationMinutes <= 0) {
        return res.status(400).json({
          token: "400",
          response: "Invalid duration format for reactivation"
        });
      }

      updateData.expiresAt = new Date(now.getTime() + durationMinutes * 60 * 1000);
      updateData.reactivatedAt = now;
    }
    // -------------------------------------------------------------------

    updateData.modifiedOn = new Date();

    await col.updateOne({ _id: objectId }, { $set: updateData });

    return res.status(200).json({
      token: "200",
      response: "Record updated successfully",
      updatedEnabler: { ...existing, ...updateData }
    });

  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Failed to update record",
      error: err.message
    });
  }
};


const deleteUserEnabler = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const collectionName = process.env.ACCOUNT_ENABLER;

    const id = req.params.id;

    if (!id) {
      return res.status(400).json({
        token: "400",
        response: "ID is required"
      });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid _id format"
      });
    }

    const objectId = new ObjectId(id);

    const existingData = await db.collection(collectionName).findOne({ _id: objectId });

    if (!existingData) {
      return res.status(404).json({
        token: "404",
        response: "Record not found"
      });
    }

    const result = await db.collection(collectionName).deleteOne({ _id: objectId });

    return res.status(200).json({
      token: "200",
      response: "Record deleted successfully",
      deletedId: id
    });

  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Failed to delete record",
      error: err.message
    });
  }
};


async function getUserRole(req, res) {
  try {
    const db = await connectToMongoDB();
    const { user } = req.query;

    if (!user) {
      return res.status(400).json({
        token: "400",
        response: "User parameter is required"
      });
    }

    const collection = db.collection("Acc_Enabler_Test_User");

    // If user not found, return first user as fallback for testing
    let userRecord = await collection.findOne({ user });
    if (!userRecord) {
      userRecord = await collection.findOne({});
    }

    if (!userRecord) {
      return res.status(404).json({
        token: "404",
        response: "No users found in collection"
      });
    }

    return res.status(200).json({
      token: "200",
      response: "User role fetched successfully",
      data: {
        user: userRecord.user,
        role: userRecord.user
      }
    });

  } catch (error) {
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch user role",
      error: error.message
    });
  }
}

export default { getAllUserEnablers, createUserEnabler, getUserEnablersById, putUserEnablerById, deleteUserEnabler, getRoles, getAllRoles, getUserRole, updateRoleHierarchy };
