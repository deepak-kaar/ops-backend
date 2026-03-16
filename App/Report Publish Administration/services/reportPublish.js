import { connectToMongoDB } from '../../../config/connection.js';
import LoggerService from '../../../services/logger.service.js';
import dotenv from 'dotenv';
import { ObjectId } from 'mongodb';

dotenv.config();

const COLLECTION_NAME = process.env.REPORT_PUBLISH_COLLECTION || 'report_publish';

// Create a new report publish entry
const createReportPublish = async (req, res, next) => {
    const startTime = process.hrtime();
    try {
        const db = await connectToMongoDB();

        const {
            pageName,
            pageDescription,
            publishPath,
            sendAfter,
            frequency, // 'daily', 'weekly', 'monthly'
            recipients,
            cc,
            bcc,
            emailSubject,
            emailBody,
            isActive,
            createdBy
        } = req.body;

        // Validation
        if (!pageName || !publishPath || !sendAfter || !frequency || !recipients || !emailSubject) {
            return res.status(400).json({
                token: '400',
                response: 'Page Name, Publish Path, Send After, Frequency, Recipients, and Email Subject are required fields'
            });
        }

        // Validate frequency
        const validFrequencies = ['daily', 'weekly', 'monthly', 'once'];
        if (!validFrequencies.includes(frequency.toLowerCase())) {
            return res.status(400).json({
                token: '400',
                response: 'Frequency must be one of: daily, weekly, monthly, once'
            });
        }

        const newObjectId = new ObjectId();

        const reportPublishSchema = {
            _id: newObjectId,
            reportPublishId: newObjectId.toHexString(),
            pageName: pageName,
            pageDescription: pageDescription || null,
            publishPath: publishPath,
            sendAfter: new Date(sendAfter),
            frequency: frequency.toLowerCase(),
            recipients: recipients, // comma-separated email addresses
            cc: cc || null,
            bcc: bcc || null,
            emailSubject: emailSubject,
            emailBody: emailBody || null,
            isActive: isActive !== undefined ? isActive : true,
            createdBy: createdBy,
            createdDate: new Date(),
            modifiedBy: null,
            modifiedDate: null,
            lastPublishedStatus: null, // 'success', 'failed', null
            lastPublishedTs: null,
            lastPublishedError: null,
            publishCount: 0
        };

        const result = await db.collection(COLLECTION_NAME).insertOne(reportPublishSchema);

        await LoggerService.logEvent({
            level: "info",
            category: "REPORT_PUBLISH_CREATE",
            action: "CREATE_REPORT_PUBLISH_SUCCESS",
            user: LoggerService.extractUserInfo(req),
            data: { reportPublishId: reportPublishSchema.reportPublishId, pageName: pageName },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return res.json({
            token: '200',
            ReportPublish: reportPublishSchema,
            response: 'Report publish entry created successfully'
        });
    } catch (err) {
        await LoggerService.logError({
            level: "error",
            category: "REPORT_PUBLISH_CREATE",
            action: "CREATE_REPORT_PUBLISH_FAILED",
            user: LoggerService.extractUserInfo(req),
            error: { message: err.message, stack: err.stack },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return next(err);
    }
};

// Get all report publish entries
const getAllReportPublish = async (req, res, next) => {
    const startTime = process.hrtime();
    try {
        const db = await connectToMongoDB();

        const result = await db.collection(COLLECTION_NAME)
            .find({})
            .sort({ createdDate: -1 })
            .toArray();

        await LoggerService.logEvent({
            level: "info",
            category: "REPORT_PUBLISH_FETCH",
            action: "GET_ALL_REPORT_PUBLISH_SUCCESS",
            user: LoggerService.extractUserInfo(req),
            result: { count: result.length },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return res.json({
            token: '200',
            ReportPublish: result,
            count: result.length
        });
    } catch (err) {
        await LoggerService.logError({
            level: "error",
            category: "REPORT_PUBLISH_FETCH",
            action: "GET_ALL_REPORT_PUBLISH_FAILED",
            user: LoggerService.extractUserInfo(req),
            error: { message: err.message, stack: err.stack },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return next(err);
    }
};



// all reports to the dropdown
const getAllReports = async (req, res, next) => {
    const startTime = process.hrtime();
    try {
        const db = await connectToMongoDB();

        const result = await db.collection("Template Mapping")
            .find({mappingId:"6948335f97ae661b401d5cef"})
            .sort({ createdDate: -1 })
            .toArray();

        await LoggerService.logEvent({
            level: "info",
            category: "REPORT_PUBLISH_FETCH",
            action: "GET_ALL_REPORT_PUBLISH_SUCCESS",
            user: LoggerService.extractUserInfo(req),
            result: { count: result.length },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return res.json({
            token: '200',
            templates: result,
            count: result.length
        });
    } catch (err) {
        await LoggerService.logError({
            level: "error",
            category: "REPORT_PUBLISH_FETCH",
            action: "GET_ALL_REPORT_PUBLISH_FAILED",
            user: LoggerService.extractUserInfo(req),
            error: { message: err.message, stack: err.stack },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return next(err);
    }
};

// Get report publish by ID
const getReportPublishById = async (req, res, next) => {
    try {
        const db = await connectToMongoDB();
        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ token: '400', response: 'Invalid ID format' });
        }

        const result = await db.collection(COLLECTION_NAME).findOne({ 
            $or: [
                { _id: new ObjectId(id) },
                { reportPublishId: id }
            ]
        });

        if (!result) {
            return res.status(404).json({ token: '404', response: 'Report publish entry not found' });
        }

        return res.json({
            token: '200',
            ReportPublish: result
        });
    } catch (err) {
        return next(err);
    }
};

// Update report publish entry
const updateReportPublish = async (req, res, next) => {
    const startTime = process.hrtime();
    try {
        const db = await connectToMongoDB();
        const id = req.params.id;

        const {
            pageName,
            pageDescription,
            publishPath,
            sendAfter,
            frequency,
            recipients,
            cc,
            bcc,
            emailSubject,
            emailBody,
            isActive,
            modifiedBy
        } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ token: '400', response: 'Invalid ID format' });
        }

        // Validate frequency if provided
        if (frequency) {
            const validFrequencies = ['daily', 'weekly', 'monthly', 'once'];
            if (!validFrequencies.includes(frequency.toLowerCase())) {
                return res.status(400).json({
                    token: '400',
                    response: 'Frequency must be one of: daily, weekly, monthly, once'
                });
            }
        }

        const updateData = {
            ...(pageName && { pageName }),
            ...(pageDescription !== undefined && { pageDescription }),
            ...(publishPath && { publishPath }),
            ...(sendAfter && { sendAfter: new Date(sendAfter) }),
            ...(frequency && { frequency: frequency.toLowerCase() }),
            ...(recipients && { recipients }),
            ...(cc !== undefined && { cc }),
            ...(bcc !== undefined && { bcc }),
            ...(emailSubject && { emailSubject }),
            ...(emailBody !== undefined && { emailBody }),
            ...(isActive !== undefined && { isActive }),
            modifiedBy: modifiedBy,
            modifiedDate: new Date()
        };

        const result = await db.collection(COLLECTION_NAME).updateOne(
            { $or: [{ _id: new ObjectId(id) }, { reportPublishId: id }] },
            { $set: updateData }
        );

        if (result.matchedCount === 0) {
            return res.status(404).json({ token: '404', response: 'Report publish entry not found' });
        }

        const updatedEntry = await db.collection(COLLECTION_NAME).findOne({ 
            $or: [{ _id: new ObjectId(id) }, { reportPublishId: id }]
        });

        await LoggerService.logEvent({
            level: "info",
            category: "REPORT_PUBLISH_UPDATE",
            action: "UPDATE_REPORT_PUBLISH_SUCCESS",
            user: LoggerService.extractUserInfo(req),
            data: { reportPublishId: id },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return res.json({
            token: '200',
            ReportPublish: updatedEntry,
            response: 'Report publish entry updated successfully'
        });
    } catch (err) {
        await LoggerService.logError({
            level: "error",
            category: "REPORT_PUBLISH_UPDATE",
            action: "UPDATE_REPORT_PUBLISH_FAILED",
            user: LoggerService.extractUserInfo(req),
            error: { message: err.message, stack: err.stack },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return next(err);
    }
};

// Delete report publish entry
const deleteReportPublish = async (req, res, next) => {
    const startTime = process.hrtime();
    try {
        const db = await connectToMongoDB();
        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ token: '400', response: 'Invalid ID format' });
        }

        const result = await db.collection(COLLECTION_NAME).deleteOne({ 
            $or: [{ _id: new ObjectId(id) }, { reportPublishId: id }]
        });

        if (result.deletedCount === 0) {
            return res.status(404).json({ token: '404', response: 'Report publish entry not found' });
        }

        await LoggerService.logEvent({
            level: "info",
            category: "REPORT_PUBLISH_DELETE",
            action: "DELETE_REPORT_PUBLISH_SUCCESS",
            user: LoggerService.extractUserInfo(req),
            data: { reportPublishId: id },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return res.json({
            token: '200',
            id: id,
            response: 'Report publish entry deleted successfully'
        });
    } catch (err) {
        await LoggerService.logError({
            level: "error",
            category: "REPORT_PUBLISH_DELETE",
            action: "DELETE_REPORT_PUBLISH_FAILED",
            user: LoggerService.extractUserInfo(req),
            error: { message: err.message, stack: err.stack },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.REPORT_PUBLISH || 'report_publish');

        return next(err);
    }
};

// Toggle active status
const toggleActiveStatus = async (req, res, next) => {
    try {
        const db = await connectToMongoDB();
        const id = req.params.id;
        const { isActive, modifiedBy } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ token: '400', response: 'Invalid ID format' });
        }

        const result = await db.collection(COLLECTION_NAME).updateOne(
            { $or: [{ _id: new ObjectId(id) }, { reportPublishId: id }] },
            { 
                $set: { 
                    isActive: isActive,
                    modifiedBy: modifiedBy,
                    modifiedDate: new Date()
                } 
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).json({ token: '404', response: 'Report publish entry not found' });
        }

        return res.json({
            token: '200',
            response: `Report publish entry ${isActive ? 'activated' : 'deactivated'} successfully`
        });
    } catch (err) {
        return next(err);
    }
};

// Manual trigger to send report
const triggerReportSend = async (req, res, next) => {
    try {
        const db = await connectToMongoDB();
        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ token: '400', response: 'Invalid ID format' });
        }

        const reportEntry = await db.collection(COLLECTION_NAME).findOne({ 
            $or: [{ _id: new ObjectId(id) }, { reportPublishId: id }]
        });

        if (!reportEntry) {
            return res.status(404).json({ token: '404', response: 'Report publish entry not found' });
        }

        // Import and call the send function
        const { sendReportEmail } = await import('./reportPublishCron.js');
        await sendReportEmail(reportEntry);

        // Update last published info
        await db.collection(COLLECTION_NAME).updateOne(
            { _id: reportEntry._id },
            { 
                $set: { 
                    lastPublishedStatus: 'success',
                    lastPublishedTs: new Date(),
                    lastPublishedError: null
                },
                $inc: { publishCount: 1 }
            }
        );

        return res.json({
            token: '200',
            response: 'Report sent successfully'
        });
    } catch (err) {
        // Update failure status
        try {
            const db = await connectToMongoDB();
            const id = req.params.id;
            await db.collection(COLLECTION_NAME).updateOne(
                { $or: [{ _id: new ObjectId(id) }, { reportPublishId: id }] },
                { 
                    $set: { 
                        lastPublishedStatus: 'failed',
                        lastPublishedTs: new Date(),
                        lastPublishedError: err.message
                    }
                }
            );
        } catch (updateErr) {
            console.error('Error updating failure status:', updateErr);
        }

        return res.status(500).json({
            token: '500',
            response: 'Failed to send report',
            error: err.message
        });
    }
};

export default {
    createReportPublish,
    getAllReportPublish,
    getReportPublishById,
    updateReportPublish,
    deleteReportPublish,
    toggleActiveStatus,
    triggerReportSend,
    getAllReports
};
