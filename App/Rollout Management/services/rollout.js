
import LoggerService from '../../../services/logger.service.js';
import dotenv from 'dotenv';
import { ObjectId } from 'mongodb';
import { connectToMongoDB } from '../../../config/connection.js';

dotenv.config();

const COLLECTION_NAME = 'Rollout';
const LABELS_COLLECTION_NAME = 'RolloutLabels';

/**
 * Create indexes for performance optimization
 */
const createIndexes = async () => {
  try {
    const db = await connectToMongoDB();
    const collection = db.collection(COLLECTION_NAME);
    const labelsCollection = db.collection(LABELS_COLLECTION_NAME);
    
    // Create indexes for optimized queries with grouped structure
    await collection.createIndex({ label: 1, status: 1 }); // Primary index for label-based queries (most important)
    await collection.createIndex({ status: 1, timestamp: -1 });
    await collection.createIndex({ commitId: 1 });
    await collection.createIndex({ 'changes.id': 1 }); // Index for finding changes within label documents
    await collection.createIndex({ timestamp: -1 });
    
    // Create indexes for labels collection
    await labelsCollection.createIndex({ name: 1 }, { unique: true });
    await labelsCollection.createIndex({ createdAt: -1 });
    
    console.log('Rollout collection indexes created successfully');
  } catch (error) {
    console.error('Error creating indexes:', error);
  }
};

// Initialize indexes on first load
createIndexes();

/**
 * Track a change (create, edit, delete operation)
 */
const trackChange = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const { module, action, label, data, oldData, changedFields, fieldDiff, rolloutLabel } = req.body;

    if (!module || !action || !label) {
      return res.status(400).json({
        token: '400',
        response: 'Module, action, and label are required'
      });
    }

    // Validate rolloutLabel (the label under which this change is grouped)
    if (!rolloutLabel || typeof rolloutLabel !== 'string' || rolloutLabel.trim() === '') {
      return res.status(400).json({
        token: '400',
        response: 'Rollout label is required. Please select a label before performing this action.'
      });
    }

    if (!['create', 'edit', 'delete'].includes(action)) {
      return res.status(400).json({
        token: '400',
        response: 'Action must be one of: create, edit, delete'
      });
    }

    const changeId = new ObjectId().toHexString();

    // Remove any diff metadata from the payload before storing raw data
    const sanitizedData = data ? { ...data } : {};
    delete sanitizedData.changedFields;
    delete sanitizedData.fieldDiff;

    // Prefer diff metadata sent explicitly; fallback to any nested values
    const incomingChangedFields = Array.isArray(changedFields)
      ? changedFields
      : Array.isArray(data?.changedFields)
        ? data.changedFields
        : [];

    const incomingFieldDiff = (fieldDiff && typeof fieldDiff === 'object')
      ? fieldDiff
      : (data?.fieldDiff && typeof data.fieldDiff === 'object')
        ? data.fieldDiff
        : null;

    const change = {
      id: changeId,
      module,
      action,
      label,
      data: sanitizedData,
      oldData: oldData || null, // Store old data for diff view
      timestamp: new Date(),
      status: 'staged'
    };

    // For edit actions, store field-level diff if provided (either top-level or nested)
    if (action === 'edit') {
      if (incomingChangedFields.length > 0) {
        change.changedFields = incomingChangedFields;
      }
      if (incomingFieldDiff) {
        change.fieldDiff = incomingFieldDiff;
      }
    }

    // Ensure the rollout label exists in the labels collection
    const labelName = rolloutLabel.trim();
    const labelsCollection = db.collection(LABELS_COLLECTION_NAME);
    
    // Check if label exists, if not create it
    const existingLabel = await labelsCollection.findOne({ name: labelName });
    if (!existingLabel) {
      await labelsCollection.insertOne({
        name: labelName,
        createdAt: new Date(),
        createdBy: LoggerService.extractUserInfo(req)?.user || 'System'
      });
    }

    // Use grouped structure: { label: "LabelName", changes: [{change1}, {change2}] }
    // This allows efficient querying by label in real-time
    const collection = db.collection(COLLECTION_NAME);
    
    // Find or create the label document
    const labelDoc = await collection.findOne({ label: labelName, status: 'staged' });
    
    if (labelDoc) {
      // Label document exists, add change to the changes array
      await collection.updateOne(
        { _id: labelDoc._id },
        {
          $push: { changes: change },
          $set: { 
            updatedAt: new Date(),
            updatedBy: LoggerService.extractUserInfo(req)?.user || 'System'
          }
        }
      );
    } else {
      // Create new label document with this change
      const rolloutDocument = {
        _id: new ObjectId(),
        label: labelName,
        changes: [change],
        status: 'staged',
        timestamp: new Date(),
        createdAt: new Date(),
        createdBy: LoggerService.extractUserInfo(req)?.user || 'System'
      };
      
      await collection.insertOne(rolloutDocument);
    }

    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_TRACK',
      action: 'TRACK_CHANGE_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { changeId, module, action, label },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      response: 'Change tracked successfully',
      change: change
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_TRACK',
      action: 'TRACK_CHANGE_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Get all staged changes (optimized with pagination)
 */
const getStagedChanges = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const skip = (page - 1) * limit;
    
    const moduleFilter = req.query.module;
    const actionFilter = req.query.action;
    const labelFilter = req.query.label;
    
    // Build query with indexes in mind - query by label for efficient lookup
    const query = { status: 'staged' };
    if (labelFilter) query['label'] = labelFilter; // Filter by rollout label

    // Use aggregation to unwind changes array and filter
    const pipeline = [
      { $match: query },
      { $unwind: '$changes' }, // Unwind the changes array
      { $replaceRoot: { newRoot: { $mergeObjects: ['$changes', { rolloutLabel: '$label' }] } } }, // Flatten and add rolloutLabel
      { $sort: { timestamp: -1 } }
    ];

    // Apply module and action filters after unwinding
    if (moduleFilter) {
      pipeline.push({ $match: { module: moduleFilter } });
    }
    if (actionFilter) {
      pipeline.push({ $match: { action: actionFilter } });
    }

    // Count total before pagination
    const countPipeline = [...pipeline];
    const totalCountResult = await db.collection(COLLECTION_NAME).aggregate([
      ...countPipeline,
      { $count: 'total' }
    ]).toArray();
    const totalCount = totalCountResult.length > 0 ? totalCountResult[0].total : 0;

    // Add pagination and projection
    pipeline.push(
      { $skip: skip },
      { $limit: limit },
      {
        $project: {
          _id: 0,
          id: '$id',
          module: '$module',
          action: '$action',
          label: '$label',
          rolloutLabel: '$rolloutLabel',
          data: '$data',
          oldData: '$oldData',
          changedFields: '$changedFields',
          fieldDiff: '$fieldDiff',
          timestamp: '$timestamp',
          status: '$status'
        }
      }
    );

    const changes = await db.collection(COLLECTION_NAME).aggregate(pipeline).toArray();

    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_FETCH',
      action: 'FETCH_STAGED_CHANGES_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { count: changes.length, total: totalCount, page, limit },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      changes,
      pagination: {
        page,
        limit,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limit)
      }
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_FETCH',
      action: 'FETCH_STAGED_CHANGES_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Unstage a change
 */
const unstageChange = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const { changeId } = req.params;

    if (!changeId) {
      return res.status(400).json({
        token: '400',
        response: 'Change ID is required'
      });
    }

    const collection = db.collection(COLLECTION_NAME);
    
    // Find the document containing this change (using new grouped structure)
    const labelDoc = await collection.findOne({
      status: 'staged',
      'changes.id': changeId
    });

    if (!labelDoc) {
      return res.status(404).json({
        token: '404',
        response: 'Change not found'
      });
    }

    // Remove the change from the changes array
    const result = await collection.updateOne(
      { _id: labelDoc._id },
      { 
        $pull: { changes: { id: changeId } },
        $set: { 
          updatedAt: new Date(),
          updatedBy: LoggerService.extractUserInfo(req)?.user || 'System'
        }
      }
    );

    // If the changes array is now empty, delete the label document
    const updatedDoc = await collection.findOne({ _id: labelDoc._id });
    if (updatedDoc && (!updatedDoc.changes || updatedDoc.changes.length === 0)) {
      await collection.deleteOne({ _id: labelDoc._id });
    }

    const deletedCount = result.modifiedCount > 0 ? 1 : 0;

    if (deletedCount === 0) {
      return res.status(404).json({
        token: '404',
        response: 'Change not found in database. It may have already been deleted.'
      });
    }

    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_UNSTAGE',
      action: 'UNSTAGE_CHANGE_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { changeId, deletedCount },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      response: 'Change unstaged and deleted successfully',
      deletedCount
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_UNSTAGE',
      action: 'UNSTAGE_CHANGE_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Commit changes (bulk operation with transaction support)
 */
const commitChanges = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const { changeIds, message } = req.body;

    if (!changeIds || !Array.isArray(changeIds) || changeIds.length === 0) {
      return res.status(400).json({
        token: '400',
        response: 'Change IDs array is required'
      });
    }

    if (!message || message.trim().length === 0) {
      return res.status(400).json({
        token: '400',
        response: 'Commit message is required'
      });
    }

    const commitId = new ObjectId().toHexString();
    const committedAt = new Date();
    const committedBy = LoggerService.extractUserInfo(req)?.user || 'System';

    // Find all label documents containing the changes to be committed (using new grouped structure)
    const labelDocs = await db.collection(COLLECTION_NAME)
      .find({
        status: 'staged',
        'changes.id': { $in: changeIds }
      })
      .toArray();

    if (labelDocs.length === 0) {
      return res.status(404).json({
        token: '404',
        response: 'No staged changes found with provided IDs'
      });
    }

    // Update changes within each label document
    const bulkOps = labelDocs.map(labelDoc => {
      // Update only the changes that match the changeIds
      const updatedChanges = labelDoc.changes.map(change => {
        if (changeIds.includes(change.id)) {
          return {
            ...change,
            status: 'committed',
            commitId,
            commitMessage: message.trim(),
            committedAt,
            committedBy
          };
        }
        return change;
      });

      // Check if all changes in this label are being committed
      const allChangesCommitted = labelDoc.changes.every(change => 
        changeIds.includes(change.id)
      );

      return {
        updateOne: {
          filter: { _id: labelDoc._id },
          update: {
            $set: {
              changes: updatedChanges,
              status: allChangesCommitted ? 'committed' : 'staged', // Mark entire label document as committed only if all changes are committed
              commitId: allChangesCommitted ? commitId : labelDoc.commitId,
              commitMessage: allChangesCommitted ? message.trim() : labelDoc.commitMessage,
              committedAt: allChangesCommitted ? committedAt : labelDoc.committedAt,
              committedBy: allChangesCommitted ? committedBy : labelDoc.committedBy
            }
          }
        }
      };
    });

    const bulkResult = await db.collection(COLLECTION_NAME).bulkWrite(bulkOps);
    
    // Verify that all changes were updated
    if (bulkResult.modifiedCount !== changesToCommit.length) {
      await LoggerService.logError({
        level: 'warn',
        category: 'ROLLOUT_COMMIT',
        action: 'COMMIT_PARTIAL_UPDATE',
        correlationId,
        user: LoggerService.extractUserInfo(req),
        data: {
          commitId,
          expectedCount: labelDocs.length,
          modifiedCount: bulkResult.modifiedCount,
          totalChangesCommitted
        },
        performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
      }, LoggerService.MODULES.ROLLOUT);
    }

    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_COMMIT',
      action: 'COMMIT_CHANGES_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: {
        commitId,
        changeCount: totalChangesCommitted,
        message: message.trim()
      },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      response: 'Changes committed successfully',
      commit: {
        id: commitId,
        message: message.trim(),
        changesCount: totalChangesCommitted,
        timestamp: committedAt
      }
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_COMMIT',
      action: 'COMMIT_CHANGES_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Get all commits (optimized with pagination)
 */
const getCommits = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;

    // Use aggregation for better performance
    const pipeline = [
      {
        $match: {
          status: 'committed',
          commitId: { $exists: true, $ne: null }
        }
      },
      {
        $group: {
          _id: '$commitId',
          commitId: { $first: '$commitId' },
          message: { $first: '$commitMessage' },
          timestamp: { $first: '$timestamp' },
          committedBy: { $first: '$committedBy' },
          changes: { $push: '$change' },
          createdAt: { $first: '$createdAt' }
        }
      },
      { $sort: { timestamp: -1 } },
      { $skip: skip },
      { $limit: limit },
      {
        $project: {
          _id: 0,
          id: '$commitId',
          commitId: '$commitId',
          message: '$message',
          timestamp: '$timestamp',
          committedBy: '$committedBy',
          changes: '$changes',
          changesCount: { $size: '$changes' }
        }
      }
    ];

    const [commits, totalCountResult] = await Promise.all([
      db.collection(COLLECTION_NAME).aggregate(pipeline).toArray(),
      db.collection(COLLECTION_NAME).aggregate([
        {
          $match: {
            status: 'committed',
            commitId: { $exists: true, $ne: null }
          }
        },
        {
          $group: {
            _id: '$commitId'
          }
        },
        {
          $count: 'total'
        }
      ]).toArray()
    ]);

    const totalCount = totalCountResult[0]?.total || 0;

    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_FETCH',
      action: 'FETCH_COMMITS_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { count: commits.length, total: totalCount, page, limit },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      commits,
      pagination: {
        page,
        limit,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limit)
      }
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_FETCH',
      action: 'FETCH_COMMITS_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Get committed changes (flattened from commits)
 */
const getCommittedChanges = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const skip = (page - 1) * limit;

    const pipeline = [
      {
        $match: {
          status: 'committed',
          commitId: { $exists: true, $ne: null }
        }
      },
      { $sort: { timestamp: -1 } },
      { $skip: skip },
      { $limit: limit },
      {
        $project: {
          _id: 0,
          id: '$change.id',
          module: '$change.module',
          action: '$change.action',
          label: '$change.label',
          data: '$change.data',
          oldData: '$change.oldData',
          changedFields: '$change.changedFields',
          fieldDiff: '$change.fieldDiff',
          timestamp: '$change.timestamp',
          status: '$status',
          commitId: '$commitId',
          commitMessage: '$commitMessage',
          committedAt: '$committedAt',
          committedBy: '$committedBy'
        }
      }
    ];

    const [changes, totalCount] = await Promise.all([
      db.collection(COLLECTION_NAME).aggregate(pipeline).toArray(),
      db.collection(COLLECTION_NAME).countDocuments({
        status: 'committed',
        commitId: { $exists: true, $ne: null }
      })
    ]);

    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_FETCH',
      action: 'FETCH_COMMITTED_CHANGES_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { count: changes.length, total: totalCount, page, limit },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      changes,
      pagination: {
        page,
        limit,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limit)
      }
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_FETCH',
      action: 'FETCH_COMMITTED_CHANGES_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Rollback a change
 */
const rollbackChange = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const { changeId } = req.params;

    if (!changeId) {
      return res.status(400).json({
        token: '400',
        response: 'Change ID is required'
      });
    }

    const result = await db.collection(COLLECTION_NAME).deleteOne({
      'change.id': changeId,
      status: 'committed'
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({
        token: '404',
        response: 'Committed change not found'
      });
    }

    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_ROLLBACK',
      action: 'ROLLBACK_CHANGE_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { changeId },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      response: 'Change rolled back successfully'
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_ROLLBACK',
      action: 'ROLLBACK_CHANGE_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Rollback an entire commit
 */
const rollbackCommit = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const { commitId } = req.params;

    if (!commitId) {
      return res.status(400).json({
        token: '400',
        response: 'Commit ID is required'
      });
    }

    const result = await db.collection(COLLECTION_NAME).deleteMany({
      commitId,
      status: 'committed'
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({
        token: '404',
        response: 'Commit not found'
      });
    }

    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_ROLLBACK',
      action: 'ROLLBACK_COMMIT_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { commitId, deletedCount: result.deletedCount },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      response: 'Commit rolled back successfully',
      deletedCount: result.deletedCount
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_ROLLBACK',
      action: 'ROLLBACK_COMMIT_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Clear all staged changes
 */
const clearAllStaged = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();

    const result = await db.collection(COLLECTION_NAME).deleteMany({
      status: 'staged'
    });

    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_CLEAR',
      action: 'CLEAR_ALL_STAGED_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { deletedCount: result.deletedCount },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      response: 'All staged changes cleared successfully',
      deletedCount: result.deletedCount
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_CLEAR',
      action: 'CLEAR_ALL_STAGED_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Get all labels
 */
const getAllLabels = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const labelsCollection = db.collection(LABELS_COLLECTION_NAME);
    
    const labels = await labelsCollection.find({})
      .sort({ createdAt: -1 })
      .toArray();
    
    const labelNames = labels.map(label => label.name);
    
    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_LABELS',
      action: 'GET_ALL_LABELS_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { count: labelNames.length },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      response: 'Labels fetched successfully',
      labels: labelNames
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_LABELS',
      action: 'GET_ALL_LABELS_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

/**
 * Create a new label
 */
const createLabel = async (req, res, next) => {
  const startTime = process.hrtime();
  const correlationId = req.correlationId;
  
  try {
    const db = await connectToMongoDB();
    const { name } = req.body;
    
    if (!name || typeof name !== 'string' || name.trim() === '') {
      return res.status(400).json({
        token: '400',
        response: 'Label name is required'
      });
    }
    
    const labelName = name.trim();
    const labelsCollection = db.collection(LABELS_COLLECTION_NAME);
    
    // Check if label already exists
    const existingLabel = await labelsCollection.findOne({ name: labelName });
    if (existingLabel) {
      return res.status(409).json({
        token: '409',
        response: 'Label already exists'
      });
    }
    
    const newLabel = {
      name: labelName,
      createdAt: new Date(),
      createdBy: LoggerService.extractUserInfo(req)?.user || 'System'
    };
    
    await labelsCollection.insertOne(newLabel);
    
    await LoggerService.logEvent({
      level: 'info',
      category: 'ROLLOUT_LABELS',
      action: 'CREATE_LABEL_SUCCESS',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      data: { labelName },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return res.json({
      token: '200',
      response: 'Label created successfully',
      label: labelName
    });
  } catch (err) {
    await LoggerService.logError({
      level: 'error',
      category: 'ROLLOUT_LABELS',
      action: 'CREATE_LABEL_FAILED',
      correlationId,
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.ROLLOUT);

    return next(err);
  }
};

export {
  trackChange,
  getStagedChanges,
  unstageChange,
  commitChanges,
  getCommits,
  getCommittedChanges,
  rollbackChange,
  rollbackCommit,
  clearAllStaged,
  getAllLabels,
  createLabel
};

