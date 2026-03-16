// Scheduler Administration/cron/cronStartupLoader.js
import { connectToMongoDB } from "../../../config/connection.js";
import { startCron } from "./cronRegistry.js";

export async function loadCronsOnStartup() {
  try {
    const db = await connectToMongoDB();
    const collectionName = process.env.SCHEDULERJOB_COLLECTION;

    const jobs = await db.collection(collectionName).find({
      inScheduled: true
    }).toArray();

    let emailJobLen = 0;
    let accEnablerLen = 0;
    for (const job of jobs) {
      if (job.schedulerType === 'Email') {
        startCron(job.schedulerJobId, job.cronExpression, "EMAIL");
        emailJobLen+=1;
      }
      if (job.schedulerType === 'Account Enabler') { 
        startCron(job.schedulerJobId, job.cronExpression, "ACCOUNT ENABLER"); 
        accEnablerLen +=1;
      }
    }

    console.log(`Found ${emailJobLen} email cron jobs to restore`);
    console.log(`Found ${accEnablerLen} Acc Enabler cron jobs to restore`);

  } catch (err) {
    console.error("Error loading startup crons:", err);
  }
}
