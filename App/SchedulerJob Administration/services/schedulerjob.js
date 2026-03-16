import { connectToMongoDB } from '../../../config/connection.js';
import LoggerService from '../../../services/logger.service.js';
import dotenv from 'dotenv';
import { ObjectId } from 'mongodb';
import { startCron, stopCron } from "../cronJobs/cronRegistry.js";

dotenv.config();

const post_job = async (req, res, next) => {
    try {
        const db = await connectToMongoDB();
        const collectionName = process.env.SCHEDULERJOB_COLLECTION;

        const { schedulerJobName, schedulerJob, jobDescription, cronExpression, triggerName, inScheduled, schedulerType,appId,appName,orgId,orgName,selectedReport, shouldReportRegenerate, _id} = req.body;

        if (!schedulerJobName || !cronExpression) {
            return res.status(400).json({ token: '400', response: 'Mandatory fields missing' });
        }

        const newObjectId = new ObjectId();

        const jobData = {
            _id: newObjectId,
            schedulerJobId: newObjectId.toHexString(),
            schedulerJobName,
            schedulerJob,
            jobDescription,
            cronExpression,
            triggerName,
            inScheduled,
            schedulerType,
            createdOn: new Date(),
            appId,
            appName,
            orgId,
            orgName
        };

        if(shouldReportRegenerate){
            await db.collection(collectionName).updateOne(
            { _id: new ObjectId(_id) },
            { $set: { selectedReport: selectedReport, inScheduled: true } }
            );
        }
        else {
            await db.collection(collectionName).insertOne(jobData);
        }
        const isEmailType = schedulerType === 'Email';

        if (
            inScheduled === true &&
            isEmailType
        ) {
            startCron(jobData.schedulerJobId, cronExpression, "EMAIL");
        }

        const isAccountEnablerType = schedulerType === 'Account Enabler';

        if (
            inScheduled === true &&
            isAccountEnablerType
        ) {
            startCron(jobData.schedulerJobId, cronExpression, "ACCOUNT ENABLER");
        }

        const isRegenerateReportsType = schedulerType === "Re-generate Reports"

        if (
            (shouldReportRegenerate || inScheduled === true) &&
            isRegenerateReportsType &&
            shouldReportRegenerate
        ) {
            startCron(jobData.schedulerJobId, cronExpression, "RE-GENEREATE REPORTS", selectedReport);
        }

        return res.json({ token: "200", Config: jobData });

    } catch (err) {
        return next(err);
    }
};

const get_job = async (req, res, next) => {
    const startTime = process.hrtime();
    try {
        const db = await connectToMongoDB();
        const collectionName = process.env.SCHEDULERJOB_COLLECTION;

        //Scheduler Type will be received as params, either Email, Account Enabler or Re-generate Reports
        const {schedulerType, appId, orgId} = req.query;

        const pre_filter = orgId ? { schedulerType: 'Re-generate Reports', appId: appId, orgId: orgId } : { schedulerType: 'Re-generate Reports', appId: appId }

        //For Mongo Query mapping the schedulerType with the param received; if no param, setting empty filter to fetch all records 
        const filter = schedulerType ? pre_filter : {}

        const result = await db.collection(collectionName).find(filter).toArray();

        await LoggerService.logEvent({
            level: "info",
            category: "SCHEDULERJOB_FETCH",
            action: "GET_JOBS_SUCCESS",
            user: LoggerService.extractUserInfo(req),
            result: { count: result.length },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.SCHEDULERJOB);

        return res.json({ token: '200', Jobs: result });
    } catch (err) {
        await LoggerService.logError({
            level: "error",
            category: "SCHEDULERJOB_FETCH",
            action: "GET_JOBS_FAILED",
            user: LoggerService.extractUserInfo(req),
            error: { message: err.message, stack: err.stack },
            performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
        }, LoggerService.MODULES.SCHEDULERJOB);

        return next(err);
    }
};

const get_job_by_id = async (req, res, next) => {
    try {
        const db = await connectToMongoDB();
        const collectionName = process.env.SCHEDULERJOB_COLLECTION;

        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ token: '400', response: 'Invalid ID format' });
        }

        const result = await db.collection(collectionName).findOne({ _id: new ObjectId(id) });

        if (!result) {
            return res.status(404).json({ token: '404', response: 'Job not found' });
        }

        return res.json({ token: '200', Config: result });
    } catch (err) {
        return next(err);
    }
};

const update_job = async (req, res, next) => {
  try {
    const db = await connectToMongoDB();
    const collectionName = process.env.SCHEDULERJOB_COLLECTION;

    const id = req.params.id;

    const oldJob = await db.collection(collectionName).findOne({ _id: new ObjectId(id) });

    if (!oldJob) {
      return res.status(404).json({ token: "404", response: "Job not found" });
    }

    const { schedulerJobName, schedulerJob, jobDescription, cronExpression, triggerName, inScheduled, schedulerType,appId,appName,orgId,orgName } = req.body;

    const updateData = {
      schedulerJobName,
      schedulerJob,
      jobDescription,
      cronExpression,
      triggerName,
      inScheduled,
      schedulerType,
      modifiedOn: new Date(),
      appId,
      appName,
      orgId,
      orgName
    };

    await db.collection(collectionName).updateOne(
      { _id: new ObjectId(id) },
      { $set: updateData }
    );

    const updatedJob = await db.collection(collectionName).findOne({ _id: new ObjectId(id) });

    // ----------------------------
    // CRON MANAGEMENT LOGIC
    // ----------------------------

    const cronChanged = oldJob.cronExpression !== updatedJob.cronExpression;
    const typeChanged = oldJob.schedulerType !== updatedJob.schedulerType;
    const scheduleDisabled = !updatedJob.inScheduled;

    // Always stop first if:
    //  - scheduling switched off
    //  - cron expression changed
    //  - job type changed
    if (scheduleDisabled || cronChanged || typeChanged) {
      stopCron(updatedJob.schedulerJobId);
    }

    // Start only if inScheduled = true
    if (updatedJob.inScheduled) {

      if (updatedJob.schedulerType === "Email") {
        startCron(updatedJob.schedulerJobId, updatedJob.cronExpression, "EMAIL");
      }

      if (updatedJob.schedulerType === "Account Enabler") {
        startCron(updatedJob.schedulerJobId, updatedJob.cronExpression, "ACCOUNT ENABLER");
      }

    }

    return res.json({ token: "200", Job: updatedJob });

  } catch (err) {
    return next(err);
  }
};



const delete_job = async (req, res, next) => {
    try {
        const db = await connectToMongoDB();
        const collectionName = process.env.SCHEDULERJOB_COLLECTION;

        const id = req.params.id;

        const result = await db.collection(collectionName).deleteOne({ _id: new ObjectId(id) });

        if (result.deletedCount === 1) {
            //stopCron(id);  // IMPORTANT
            return res.json({ token: "200", response: "Job deleted" });
        }

        return res.status(404).json({ token: '404', response: 'Job not found' });

    } catch (err) {
        return next(err);
    }
};

const delete_job_mapping = async (req, res) => {
  try {
    const { _id } = req.body;
    if (!_id) {
      return res.status(400).json({
        message: "Id is required"
      });
    }
    const db = await connectToMongoDB();
    const collectionName = process.env.SCHEDULERJOB_COLLECTION;
    const result = await db.collection(collectionName).updateOne(
      { _id: new ObjectId(_id) },
      {
        $set: {
          inScheduled: false,
          updatedAt: new Date()
        }
      }
    );
    if (result.matchedCount === 0) {
      return res.status(404).json({
        message: "Record not found"
      });
    }
    res.status(200).json({
      message: "Job mapping updated successfully"
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      message: "Error updating job mapping"
    });
  }
};
export default { post_job, get_job, get_job_by_id, update_job, delete_job, delete_job_mapping };