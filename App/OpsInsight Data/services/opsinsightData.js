import { connectToMongoDB } from "../../../config/connection.js";
import { ObjectId } from "mongodb";
import dotenv from "dotenv";
dotenv.config();

const COLLECTION_NAME = 'OpsInsight_data';

const postCustomer = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const collectionName = COLLECTION_NAME;

    const { consumerName, consumerShortName, serviceName, consumerOrg, consumerSupport, isActive, createdBy, modifiedBy } = req.body;

    const newObjectId = new ObjectId();

    if (!consumerName || !consumerShortName || !serviceName) {
      return res.status(400).json({
        token: "400",
        response: "Consumer name, short name and service name are required and cannot be empty",
      });
    }

    // Check if consumer with same name already exists
    const existingCustomer = await db.collection(collectionName).findOne({ 
      consumerName: consumerName 
    });
    if (existingCustomer) {
      return res.status(400).json({
        token: "400",
        response: "Customer with same name already exists",
      });
    }

    const customerSchema = {
      _id: newObjectId,
      consumerName,
      consumerShortName,
      serviceName,
      consumerOrg: consumerOrg || '',
      consumerSupport: consumerSupport || '',
      isActive: isActive !== undefined ? isActive : true,
      createdBy: createdBy || 'User1',
      createdOn: new Date(),
      modifiedBy: modifiedBy || 'User1',
      modifiedOn: new Date(),
      lastRunDate: null,
      lastRunStatus: null,
      mappedAttributes: []
    };

    const result = await db.collection(collectionName).insertOne(customerSchema);
    return res.json({
      token: "200",
      response: "Successfully created customer in database",
      result
    });
  } catch (err) {
    return res
      .status(500)
      .json({
        token: "500",
        response: "Failed to create customer",
        error: err.message,
      });
  }
};

const getCustomer = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const collectionName = COLLECTION_NAME;

     const result = await db
      .collection(collectionName)
      .find({})
      .sort({ createdOn: -1, _id: -1 }) // latest first
      .toArray();

    if (result && result.length > 0) {
      return res.status(200).json({
        token: "200",
        response: "Successfully fetched customer records",
        result
      });
    } else {
      return res.status(200).json({
        token: "200",
        response: "No customer records found",
        result: []
      });
    }
  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch customer records",
      error: err.message
    });
  }
};

const getCustomerById = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const collectionName = COLLECTION_NAME;

    const id = req.params.id;

    if (!id) {
      return res.status(400).json({
        token: "400",
        response: "Customer ID is required"
      });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid Customer _id format"
      });
    }

    const objectId = new ObjectId(id);

    const result = await db.collection(collectionName).findOne({
      _id: objectId
    });

    if (result) {
      return res.status(200).json({
        token: "200",
        response: "Successfully fetched customer record",
        data: result
      });
    } else {
      return res.status(404).json({
        token: "404",
        response: "Customer record not found"
      });
    }
  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch customer record",
      error: err.message
    });
  }
};

const putCustomer = async function (req, res) {
  try {
    const db = await connectToMongoDB();
    const col = db.collection(COLLECTION_NAME);

    const id = req.params.id;
    const updateData = req.body;

    if (!id) {
      return res.status(400).json({
        token: "400",
        response: "Customer ID is required"
      });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid Customer _id format"
      });
    }

    if (!updateData || Object.keys(updateData).length === 0) {
      return res.status(400).json({
        token: "400",
        response: "At least one field should be provided for update"
      });
    }

    // Don't update _id, createdOn, createdBy
    delete updateData._id;
    delete updateData.createdOn;
    delete updateData.createdBy;
    
    updateData.modifiedOn = new Date();
    updateData.modifiedBy = updateData.modifiedBy || 'User1';

    const objectId = new ObjectId(id);

    const existing = await col.findOne({ _id: objectId });

    if (!existing) {
      return res.status(404).json({
        token: "404",
        response: "Customer record not found"
      });
    }

    await col.updateOne(
      { _id: objectId },
      { $set: updateData }
    );

    return res.status(200).json({
      token: "200",
      response: "Customer record updated successfully",
      data: { ...existing, ...updateData }
    });

  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Failed to update customer record",
      error: err.message
    });
  }
};

const deleteCustomer = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const collectionName = COLLECTION_NAME;

    const id = req.params.id;

    if (!id) {
      return res.status(400).json({
        token: "400",
        response: "Customer ID is required"
      });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid Customer _id format"
      });
    }

    const objectId = new ObjectId(id);

    const existingCustomer = await db.collection(collectionName).findOne({
      _id: objectId
    });

    if (!existingCustomer) {
      return res.status(404).json({
        token: "404",
        response: "Customer record not found"
      });
    }

    const result = await db.collection(collectionName).deleteOne({
      _id: objectId
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({
        token: "404",
        response: "Customer record not found"
      });
    }

    return res.status(200).json({
      token: "200",
      response: "Customer record deleted successfully",
      data: existingCustomer
    });
  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Failed to delete customer record",
      error: err.message
    });
  }
};

const getCustomerByName = async function (req, res) {
  try {
    const db = await connectToMongoDB();
    const collectionName = COLLECTION_NAME;

    const rawName = req.params.name;

    if (!rawName) {
      return res.status(400).json({
        token: "400",
        response: "Customer name is required"
      });
    }

    // Decode and clean possible quotes
    const decodedName = decodeURIComponent(rawName).replace(/^"+|"+$/g, '');

    const customer = await db.collection(collectionName).findOne({
      consumerName: decodedName
    });

    if (!customer) {
      return res.status(404).json({
        token: "404",
        response: "Customer record not found"
      });
    }

    return res.status(200).json({
      token: "200",
      response: "Successfully fetched customer by name",
      data: customer
    });
  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch customer by name",
      error: err.message
    });
  }
};

const getCustomerAttributes = async function (req, res) {
  try {
    const db = await connectToMongoDB();
    const collectionName = COLLECTION_NAME;

    const id = req.params.id;

    if (!id) {
      return res.status(400).json({
        token: "400",
        response: "Customer ID is required"
      });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid Customer _id format"
      });
    }

    const objectId = new ObjectId(id);

    const customer = await db.collection(collectionName).findOne({
      _id: objectId
    });

    if (!customer) {
      return res.status(404).json({
        token: "404",
        response: "Customer record not found"
      });
    }

    const mappedAttributes = customer.mappedAttributes || [];

    return res.status(200).json({
      token: "200",
      response: "Successfully fetched customer attributes",
      result: mappedAttributes
    });
  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch customer attributes",
      error: err.message
    });
  }
};

const postCustomerAttributes = async function (req, res) {
  try {
    const db = await connectToMongoDB();
    const collectionName = COLLECTION_NAME;

    const id = req.params.id;
    const { attributes } = req.body;

    if (!id) {
      return res.status(400).json({
        token: "400",
        response: "Customer ID is required"
      });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid Customer _id format"
      });
    }

    if (!attributes || !Array.isArray(attributes)) {
      return res.status(400).json({
        token: "400",
        response: "Attributes array is required"
      });
    }

    const objectId = new ObjectId(id);

    const customer = await db.collection(collectionName).findOne({
      _id: objectId
    });

    if (!customer) {
      return res.status(404).json({
        token: "404",
        response: "Customer record not found"
      });
    }

    // Update mapped attributes
    await db.collection(collectionName).updateOne(
      { _id: objectId },
      { 
        $set: { 
          mappedAttributes: attributes,
          modifiedOn: new Date(),
          modifiedBy: 'User1'
        } 
      }
    );

    return res.status(200).json({
      token: "200",
      response: "Successfully mapped attributes to customer",
      result: attributes
    });
  } catch (err) {
    return res.status(500).json({
      token: "500",
      response: "Failed to map attributes to customer",
      error: err.message
    });
  }
};

export default { 
  postCustomer, 
  getCustomer, 
  getCustomerById, 
  putCustomer, 
  deleteCustomer,
  getCustomerAttributes,
  postCustomerAttributes,
  getCustomerByName
};
