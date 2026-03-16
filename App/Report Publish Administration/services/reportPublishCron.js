// Report Publish Administration/reportPublishCron.js
import cron from "node-cron";
import nodemailer from "nodemailer";
import { connectToMongoDB } from "../../../config/connection.js";
import { ObjectId } from "mongodb";
import fs from 'fs';
import path from 'path';

const COLLECTION_NAME = process.env.REPORT_PUBLISH_COLLECTION || 'report_publish';
const PDF_REPORTS_COLLECTION = 'PDFReports';

function sanitizeFileName(name) {
    // Convert to string and handle arrays/objects
    const nameStr = Array.isArray(name) ? name.join('_') : String(name || 'report');
    return nameStr
        .replace(/[<>:"/\\|?*]+/g, '_')
        .replace(/\s+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 80) || 'report';
}

function formatTimestamp(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function formatDateFolder(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function buildReportFilePath(publishPath, reportName, useSubfolder = false) {
    const trimmedPath = String(publishPath || '').trim();
    if (!trimmedPath) {
        throw new Error('Publish path is empty');
    }

    let basePath = trimmedPath;
    
    // If useSubfolder is true, add today's date as subfolder
    if (useSubfolder) {
        basePath = path.join(trimmedPath, formatDateFolder(new Date()));
    }

    const extension = path.extname(trimmedPath);
    if (extension && !useSubfolder) {
        return trimmedPath;
    }

    const safeName = sanitizeFileName(reportName);
    const fileName = `${safeName}_${formatTimestamp(new Date())}.pdf`;
    return path.join(basePath, fileName);
}

function writePdfToPublishPath(publishPath, pdfBuffer, reportName, useSubfolder = false) {
    console.log(`[PDF WRITE] Starting PDF write process for report: ${reportName}`);
    
    if (!pdfBuffer) {
        throw new Error('PDF buffer is missing');
    }
    console.log(`[PDF WRITE] PDF buffer received, length: ${pdfBuffer.length} characters`);

    let base64String = String(pdfBuffer).trim();
    
    // Check if data URL prefix exists
    if (!base64String.startsWith('data:application/pdf;base64,')) {
        console.log(`[PDF WRITE] Adding data URL prefix`);
        base64String = 'data:application/pdf;base64,' + base64String;
    }
    
    // Now strip the prefix for decoding
    const base64Prefix = base64String.indexOf('base64,');
    base64String = base64String.substring(base64Prefix + 7).replace(/\s/g, '');
    console.log(`[PDF WRITE] Base64 string length after processing: ${base64String.length}`);

    const buffer = Buffer.from(base64String, 'base64');
    console.log(`[PDF WRITE] Decoded buffer size: ${buffer.length} bytes`);
    
    const filePath = buildReportFilePath(publishPath, reportName, useSubfolder);
    console.log(`[PDF WRITE] Target file path: ${filePath}`);
    
    const directory = path.dirname(filePath);
    console.log(`[PDF WRITE] Target directory: ${directory}`);

    if (!fs.existsSync(directory)) {
        console.log(`[PDF WRITE] Directory does not exist, creating: ${directory}`);
        fs.mkdirSync(directory, { recursive: true });
        console.log(`[PDF WRITE] Directory created successfully`);
    } else {
        console.log(`[PDF WRITE] Directory already exists`);
    }

    fs.writeFileSync(filePath, buffer);
    console.log(`[PDF WRITE] ✅ PDF file written successfully to: ${filePath}`);
    
    // Verify file was written
    const fileStats = fs.statSync(filePath);
    console.log(`[PDF WRITE] File size on disk: ${fileStats.size} bytes`);
    
    return filePath;
}

export function startReportPublishCron() {
    const cronExpression = "* * * * *"; // Every minute

    console.log("STARTING REPORT PUBLISH CRON: Running every 1 minute...");

    return cron.schedule(cronExpression, async () => {
        console.log("REPORT PUBLISH CRON: Checking scheduled reports...");
        await runReportPublishProcess();
    });
}

export async function runReportPublishProcess() {
    try {
        const db = await connectToMongoDB();
        const now = new Date();

        console.log(`\n========== REPORT PUBLISH CRON: ${now.toLocaleString()} ==========`);

        const reports = await db.collection(COLLECTION_NAME).find({
            $or: [{ isActive: true }, { isActive: "true" }]
        }).toArray();

        console.log(`Found ${reports.length} active report(s) to check`);
  

        for (let report of reports) {
           
            const shouldSend = shouldSendReport(report, now);
            
            if (shouldSend) {
                console.log(`\n>>> SENDING REPORT: "${report.pageDescription}" to ${report.recipients}`);
                try {
                    await sendReportEmail(report);
                    
                    await db.collection(COLLECTION_NAME).updateOne(
                        { _id: report._id },
                        { 
                            $set: { 
                                lastPublishedStatus: 'success',
                                lastPublishedTs: new Date(),
                                lastPublishedError: null
                            },
                            $inc: { publishCount: 1 }
                        }
                    );
                    
                    console.log(`REPORT PUBLISH: Successfully sent report "${report.pageDescription}"`);
                } catch (sendError) {
                    console.error(`REPORT PUBLISH: Error sending report "${report.pageDescription}":`, sendError);
                    
                    await db.collection(COLLECTION_NAME).updateOne(
                        { _id: report._id },
                        { 
                            $set: { 
                                lastPublishedStatus: 'failed',
                                lastPublishedTs: new Date(),
                                lastPublishedError: sendError.message
                            }
                        }
                    );
                }
            }
        }
    } catch (err) {
        console.error("REPORT PUBLISH CRON ERROR:", err);
    }
}

function shouldSendReport(report, now) {
    const sendAfter = new Date(report.sendAfter);
    const lastPublished = report.lastPublishedTs ? new Date(report.lastPublishedTs) : null;
    
    const currentHour = now.getHours();
    const currentMinute = now.getMinutes();
    const sendHour = sendAfter.getHours();
    const sendMinute = sendAfter.getMinutes();
    
    const currentTimeInMinutes = currentHour * 60 + currentMinute;
    const sendTimeInMinutes = sendHour * 60 + sendMinute;
    
    console.log(`REPORT PUBLISH CHECK: "${report.pageDescription}" - Current: ${currentHour}:${currentMinute}, Scheduled: ${sendHour}:${sendMinute}, Frequency: ${report.frequency}`);
    
    if (currentTimeInMinutes < sendTimeInMinutes) {
        console.log(`  → Not yet time (${currentTimeInMinutes} < ${sendTimeInMinutes})`);
        return false;
    }
    
    if (report.frequency === 'once') {
        const shouldSend = !lastPublished;
        console.log(`  → Once frequency, never sent: ${shouldSend}`);
        return shouldSend;
    }
    
    if (!lastPublished) {
        console.log(`  → Never sent before, sending now`);
        return true;
    }
    
    const lastPublishedDate = new Date(lastPublished);
    const isSameDay = lastPublishedDate.toDateString() === now.toDateString();
    
    const timeSinceLastSend = now.getTime() - lastPublished.getTime();
    const hoursSinceLastSend = timeSinceLastSend / (1000 * 60 * 60);
    const daysSinceLastSend = hoursSinceLastSend / 24;
    
    console.log(`  → Last sent: ${lastPublishedDate.toLocaleString()}, Hours since: ${hoursSinceLastSend.toFixed(2)}`);
    
    switch (report.frequency) {
        case 'daily':
            if (isSameDay) {
                console.log(`  → Already sent today`);
                return false;
            }
            const dailyResult = hoursSinceLastSend >= 12;
            console.log(`  → Daily check: ${dailyResult}`);
            return dailyResult;
            
        case 'weekly':
            const weeklyResult = daysSinceLastSend >= 6;
            console.log(`  → Weekly check: ${weeklyResult}`);
            return weeklyResult;
            
        case 'monthly':
            const monthlyResult = daysSinceLastSend >= 27;
            console.log(`  → Monthly check: ${monthlyResult}`);
            return monthlyResult;
            
        default:
            console.log(`  → Unknown frequency: ${report.frequency}`);
            return false;
    }
}

function processEmailAddresses(emailString) {
    if (!emailString) return undefined;
    return emailString.split(',').map(email => email.trim()).filter(email => email.length > 0);
}

async function readReportFile(filePath) {
    const buffer = fs.readFileSync(filePath);
    return {
        buffer,
        filename: path.basename(filePath),
        contentType: 'application/pdf'
    };
}

/**
 * Send email with the report attachment
 */
export async function sendReportEmail(report) {
    const db = await connectToMongoDB();
    let generatedFilePaths = [];

    try {
        // STEP 1: Generate and save PDFs FIRST (before email attempt)
        if (report.publishPath) {
            // Get pageName array - ensure it's always an array
            const pageNames = Array.isArray(report.pageName) ? report.pageName : [report.pageName];
            const hasMultipleReports = pageNames.length > 1;
            
       

            // Fetch all PDF documents for the given report IDs
            const pdfDocs = await db.collection(PDF_REPORTS_COLLECTION).find({ 
                "data.reportId": { $in: pageNames }
            }).toArray();


            if (pdfDocs.length === 0) {
                throw new Error(`No PDF documents found for report IDs: ${pageNames.join(', ')}`);
            }

            // Process each PDF document synchronously
            for (const pdfDoc of pdfDocs) {
     

                // Check for pdfBuffer in different possible locations
                let pdfBuffer = pdfDoc.pdfBuffer || pdfDoc.data?.pdfBuffer;
                
                if (!pdfBuffer) {
                    console.error(`[PDF GENERATION] Available fields in document:`, JSON.stringify(Object.keys(pdfDoc)));
                    if (pdfDoc.data) {
                        console.error(`[PDF GENERATION] Available fields in data:`, JSON.stringify(Object.keys(pdfDoc.data)));
                    }
                    console.warn(`[PDF GENERATION] ⚠️ Skipping document ${pdfDoc._id} - pdfBuffer field is missing`);
                    continue;
                }
                
                console.log(`[PDF GENERATION] pdfBuffer field found, length: ${pdfBuffer.length}`);

                // Use reportName from the PDF document for filename
                const reportName = pdfDoc.data?.reportName || pdfDoc.reportName || report.pageDescription || `report_${pdfDoc._id}`;
                
                const filePath = writePdfToPublishPath(
                    report.publishPath, 
                    pdfBuffer, 
                    reportName, 
                    hasMultipleReports
                );
                
                generatedFilePaths.push({
                    path: filePath,
                    reportName: reportName
                });
                
                console.log(`[PDF GENERATION] ✅ PDF saved: ${filePath}`);
            }

            if (generatedFilePaths.length === 0) {
                throw new Error(`Failed to generate any PDF files for report IDs: ${pageNames.join(', ')}`);
            }

            console.log(`\n[PDF GENERATION] Successfully generated ${generatedFilePaths.length} PDF(s)`);
        }

        // STEP 2: Now attempt to send email
        console.log(`\n[EMAIL] Starting email send process...`);
        const collectionName = process.env.EMAIL_USER_COLLECTION;

        let emailConfig = await db.collection(collectionName).findOne({ key: "EMAIL_KEY" });

        if (!emailConfig) {
            console.warn("[EMAIL] EMAIL_KEY not found → using first document in collection as fallback.");
            emailConfig = await db.collection(collectionName).findOne({});
        }

        if (!emailConfig) {
            throw new Error("No email configuration found in the database.");
        }

        const transporter = nodemailer.createTransport({
            host: 'exchange.aramco.com.sa',
            port: 25,
            secure: false,
            secureProtocol: 'TLSv1_2_method',
            pool: true,
            requireTLS: false,
            auth: { user: emailConfig.user, pass: emailConfig.pass },
            tls: { rejectUnauthorized: false, ignoreTLS: true }
        });

        const attachments = [];

        // Attach all generated PDF files
        for (const fileInfo of generatedFilePaths) {
            console.log(`[EMAIL] Reading PDF file from: ${fileInfo.path}`);
            const reportFile = await readReportFile(fileInfo.path);
            console.log(`[EMAIL] PDF file read successfully, size: ${reportFile.buffer.length} bytes`);
            
            attachments.push({
                filename: reportFile.filename,
                content: reportFile.buffer,
                contentType: reportFile.contentType
            });
            console.log(`[EMAIL] PDF attached to email as: ${reportFile.filename}`);
        }

        // Build email body with status information
        let htmlBody = report.emailBody || '';
        
        // Add report details if no custom body
        if (!htmlBody) {
            const publishCount = (report.publishCount || 0) + 1;
            const fileListHtml = generatedFilePaths.map(f => 
                `<li>${f.reportName}: ${f.path}</li>`
            ).join('');
            
            htmlBody = `
                <html>
                <body style="font-family: Arial, sans-serif;">
                    <h2>${report.pageDescription || 'Report'}</h2>
                    <p>Please find the attached report(s).</p>
                    ${generatedFilePaths.length > 0 ? `
                        <p><strong>Reports saved to:</strong></p>
                        <ul>${fileListHtml}</ul>
                    ` : ''}
                    <hr>
                    <table style="color: #666; font-size: 12px; border-collapse: collapse;">
                        <tr><td style="padding: 4px 8px;"><strong>Status:</strong></td><td style="padding: 4px 8px; color: green;">✓ Success</td></tr>
                        <tr><td style="padding: 4px 8px;"><strong>Reports Generated:</strong></td><td style="padding: 4px 8px;">${generatedFilePaths.length}</td></tr>
                        <tr><td style="padding: 4px 8px;"><strong>Frequency:</strong></td><td style="padding: 4px 8px;">${report.frequency}</td></tr>
                        <tr><td style="padding: 4px 8px;"><strong>Generated:</strong></td><td style="padding: 4px 8px;">${new Date().toLocaleString()}</td></tr>
                        <tr><td style="padding: 4px 8px;"><strong>Publish Count:</strong></td><td style="padding: 4px 8px;">#${publishCount}</td></tr>
                    </table>
                    <p style="color: #999; font-size: 11px; margin-top: 20px;">This is an automated email sent by the Report Publish System.</p>
                </body>
                </html>
            `;
        }

        const toEmails = processEmailAddresses(report.recipients);

        if (!toEmails || toEmails.length === 0) {
            throw new Error('No recipients specified for the report');
        }

        await transporter.sendMail({
            from: emailConfig.user,
            to: toEmails,
            cc: processEmailAddresses(report.cc),
            bcc: processEmailAddresses(report.bcc),
            subject: report.emailSubject,
            html: htmlBody,
            attachments: attachments
        });

        console.log(`[EMAIL] ✅ Email sent successfully to ${toEmails.length} recipient(s) with ${attachments.length} attachment(s)`);

    } catch (error) {
        console.error(`[ERROR] Failed during report process:`, error.message);
        
        // If PDFs were generated successfully but email failed, that's still partial success
        if (generatedFilePaths.length > 0) {
            console.log(`[INFO] ⚠️ ${generatedFilePaths.length} PDF(s) were saved successfully, but email failed`);
            generatedFilePaths.forEach(f => console.log(`  - ${f.path}`));
        }
        
        throw error;
    }
}

export default {
    startReportPublishCron,
    runReportPublishProcess,
    sendReportEmail
};
