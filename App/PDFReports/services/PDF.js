import puppeteer from "puppeteer-core";
import { performance } from "perf_hooks";
import fs from 'fs';
import { execSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { connectToMongoDB } from "../../../config/connection.js";
import nodemailer from "nodemailer";
import { report } from "process";
import crypto from 'crypto';
import { getReportImage } from "../../Report Image Administration/services/report_image_gridfs_service.js";
import { getAttachment } from "../../Email Administration/services/email_gridfs_service.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);


const PDF_REPORTS_COLLECTION = 'PDFReports';
/**
 * Get the browser executable path based on environment
 * Priority: 1. Environment variable, 2. Docker path, 3. System detection
 */
function getBrowserExecutablePath() {
    // First priority: Check environment variable
    if (process.env.PUPPETEER_EXECUTABLE_PATH) {
        console.log(`📌 Using browser from PUPPETEER_EXECUTABLE_PATH: ${process.env.PUPPETEER_EXECUTABLE_PATH}`);
        return process.env.PUPPETEER_EXECUTABLE_PATH;
    }

    // Second priority: Docker/container paths
    const dockerPaths = [
        "/app/google-chrome",
        "/app/chrome/google-chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser"
    ];

    for (const dockerPath of dockerPaths) {
        try {
            if (fs.existsSync(dockerPath)) {
                console.log(`📌 Found browser at Docker path: ${dockerPath}`);
                return dockerPath;
            }
        } catch (error) {
            // Continue checking other paths
        }
    }

    // Third priority: Try to detect system browser (macOS, Linux)
    try {
        if (process.platform === 'darwin') {
            // macOS paths
            const macPaths = [
                '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
                '/Applications/Chromium.app/Contents/MacOS/Chromium'
            ];
            for (const macPath of macPaths) {
                if (fs.existsSync(macPath)) {
                    console.log(`📌 Found browser at macOS path: ${macPath}`);
                    return macPath;
                }
            }
        } else if (process.platform === 'linux') {
            // Try to find Chrome/Chromium using which command
            try {
                const chromePath = execSync('which google-chrome', { encoding: 'utf8' }).trim();
                if (chromePath && fs.existsSync(chromePath)) {
                    console.log(`📌 Found browser using 'which': ${chromePath}`);
                    return chromePath;
                }
            } catch (error) {
                // Try chromium
                try {
                    const chromiumPath = execSync('which chromium-browser', { encoding: 'utf8' }).trim();
                    if (chromiumPath && fs.existsSync(chromiumPath)) {
                        console.log(`📌 Found browser using 'which chromium-browser': ${chromiumPath}`);
                        return chromiumPath;
                    }
                } catch (error) {
                    // Continue to default
                }
            }
        }
    } catch (error) {
        console.warn('⚠️ Could not detect system browser:', error.message);
    }

    // Default fallback
    const defaultPath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
    console.log(`⚠️ Using default browser path: ${defaultPath}`);
    return defaultPath;
}

/**
 * Convert relative font URLs to base64 embedded fonts
 * This ensures fonts are available when Puppeteer renders the PDF
 */
function embedFontsAsBase64(htmlContent) {
    // Font mapping: CSS path -> actual file path
    const fontMapping = {
        '/assets/fonts/manifapro/ManifaPro2_2.224 Variable.ttf': path.join(__dirname, 'fonts', 'manifapro', 'ManifaPro2_2.224 Variable.ttf'),
        '/assets/fonts/manifapro/ManifaPro2_2.224-RegularItalic.otf': path.join(__dirname, 'fonts', 'manifapro', 'ManifaPro2_2.224-RegularItalic.otf'),
        '/assets/fonts/ghawar/Ghawar_1.311 VariableGX.ttf.ttf': path.join(__dirname, 'fonts', 'ghawar', 'Ghawar_1.311 VariableGX.ttf.ttf'),
        '/assets/fonts/segoe/SegoeUI.ttf': path.join(__dirname, 'fonts', 'segoe', 'SegoeUI.ttf'),
        '/assets/fonts/trebuchet/TrebuchetMS.ttf': path.join(__dirname, 'fonts', 'trebuchet', 'TrebuchetMS.ttf'),
    };

    let updatedHtml = htmlContent;
    const processedBlocks = new Set(); // Track processed font-face blocks to avoid duplicates

    // Find all @font-face declarations with url() references
    // This regex matches @font-face blocks and captures the URL
    const fontFaceRegex = /@font-face\s*\{([\s\S]*?)\}/g;
    let match;

    while ((match = fontFaceRegex.exec(htmlContent)) !== null) {
        const fontFaceBlock = match[0];
        const fontFaceContent = match[1];

        // Skip if already processed
        if (processedBlocks.has(fontFaceBlock)) {
            continue;
        }

        // Extract URL from src property (handles various formats)
        const urlMatch = fontFaceContent.match(/src:\s*url\(['"]?([^'")]+)['"]?\)/);
        if (!urlMatch) {
            continue;
        }

        const originalFontUrl = urlMatch[1];

        // Normalise CSS escapes in URL (e.g. "\ " -> " ")
        const fontUrl = originalFontUrl.replace(/\\ /g, " ");

        // Helper function to embed a font file
        const embedFont = (fontFilePath) => {
            try {
                if (fs.existsSync(fontFilePath)) {
                    // Read font file and convert to base64
                    const fontBuffer = fs.readFileSync(fontFilePath);
                    const fontBase64 = fontBuffer.toString('base64');

                    // Determine MIME type based on file extension
                    const ext = path.extname(fontFilePath).toLowerCase();
                    let mimeType = 'font/truetype';
                    if (ext === '.otf') {
                        mimeType = 'font/opentype';
                    } else if (ext === '.woff') {
                        mimeType = 'font/woff';
                    } else if (ext === '.woff2') {
                        mimeType = 'font/woff2';
                    }

                    // Create data URI
                    const dataUri = `data:${mimeType};base64,${fontBase64}`;

                    // Replace the URL in the font-face block
                    const updatedFontFace = fontFaceBlock.replace(
                        /url\(['"]?[^'")]+['"]?\)/,
                        `url('${dataUri}')`
                    );

                    // Replace in the HTML (only once per block)
                    updatedHtml = updatedHtml.replace(fontFaceBlock, updatedFontFace);
                    processedBlocks.add(fontFaceBlock);
                    console.log(`✅ Embedded font: ${fontUrl} -> ${path.basename(fontFilePath)}`);
                    return true;
                }
            } catch (error) {
                console.error(`❌ Error embedding font ${fontUrl}:`, error.message);
            }
            return false;
        };

        // Check if this font is in our mapping
        if (fontMapping[fontUrl]) {
            embedFont(fontMapping[fontUrl]);
        } else {
            // Try to resolve relative paths dynamically
            // Extract font filename and directory from URL
            const fontFileName = path.basename(fontUrl);
            const urlParts = fontUrl.split('/').filter(p => p);
            const fontDirName = urlParts.length > 1 ? urlParts[urlParts.length - 2] : '';

            // Try common font directories
            const possiblePaths = [];
            if (fontDirName) {
                possiblePaths.push(path.join(__dirname, 'fonts', fontDirName, fontFileName));
            }
            possiblePaths.push(path.join(__dirname, 'fonts', fontFileName));

            let fontFound = false;
            for (const possiblePath of possiblePaths) {
                if (embedFont(possiblePath)) {
                    fontFound = true;
                    break;
                }
            }

            if (!fontFound) {
                console.warn(`⚠️ Could not resolve font: ${fontUrl} (original: ${originalFontUrl})`);
            }
        }
    }

    return updatedHtml;
}

const generate_pdfReport = async function (req, res) {
    const startTime = performance.now();
    try {
        const htmlContent = req.body;
        if (!htmlContent) {
            return res.status(400).json({ error: "HTML content is required in the request body." });
        }

        // Remove specific classes/styles if necessary
        let updatedHtml = htmlContent.replace(
            /\.h-screen\s*{[\s\S]*?}/g,
            "/* $& */"
        ).replace(
            /\.overflow-y-auto\s*{[\s\S]*?}/g,
            "/* $& */"
        );

        // Embed fonts as base64 to ensure they're available in PDF
        updatedHtml = embedFontsAsBase64(updatedHtml);

        // Get browser executable path
        const executablePath = getBrowserExecutablePath();
        console.log(`Launching browser with executable: ${executablePath}`);

        // Launch Puppeteer with optimized arguments for OpenShift
        const browser = await puppeteer.launch({
            executablePath: executablePath,
            headless: true,
            args: [
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-crash-reporter",
                "--disable-gpu",
                "--disable-dev-shm-usage",
                "--disable-software-rasterizer",
                "--remote-debugging-port=9222",
                "--disable-extensions",
                "--disable-background-networking",
                "--disable-sync",
                "--disable-default-apps",
                "--no-first-run",
                "--no-zygote",
               "--user-data-dir=C:/Users/Barani/AppData/Local/Temp/chrome-user-data",
                "--crash-dumps-dir=/tmp/crash-dumps", // Prevents database error
            ],
            env: {
                HOME: "/tmp" // Sets a writable home directory
            }
        });

        console.log("🚀 Puppeteer launched successfully!");

        const page = await browser.newPage();
        await page.emulateMediaType("screen");
        await page.setContent(updatedHtml, { waitUntil: "networkidle0" });

        // Generate the PDF
        const pdfBuffer = await page.pdf({
            format: "A4",
            printBackground: true,
            scale: 0.5,
            margin: {
                top: "10mm",
                bottom: "10mm",
                left: "10mm",
                right: "10mm",
            },
            displayHeaderFooter: true,
            headerTemplate: "<div></div>",
            footerTemplate: `
                    <div style="font-size: 10px;font-family: ghawar; text-align: center; width: 100%; padding-top: 10px;">
                        Page <span class="pageNumber"></span> of <span class="totalPages"></span>
                    </div>
                `,
        });

        await browser.close();
        console.log("✅ PDF generated successfully!");

        // Calculate time taken
        const endTime = performance.now();
        const timeTaken = ((endTime - startTime) / 1000).toFixed(2);

        // Send the PDF as a response without saving to disk
        res.set({
            "Content-Type": "application/pdf",
            "Content-Disposition": 'attachment; filename="report.pdf"',
        });
        res.send(pdfBuffer);
        console.log(`📄 PDF response sent successfully. Time taken: ${timeTaken} seconds`);
    } catch (error) {
        console.error("❌ Error generating PDF:", error);
        res.status(500).json({ error: "Failed to generate PDF", details: error.message });
    }
}

const store_pdfReport = async function (req, res) {
    try {
        const pdfBuffer = req.body.pdfBuffer;
        if (!pdfBuffer) {
                return res.status(400).json({ error: "PDF buffer is required in the request body." });
        }
        const result = await store_pdfReportHelper_manual(pdfBuffer, req.body.reportId, req.body.reportMappingId)
        return res.status(200).json({ message: "PDF stored successfully", data: result });
    }
    catch (error) {
        console.error(" Error storing PDF:", error);
        res.status(500).json({ error: "Failed to store PDF", details: error.message });
    }
}

const store_pdfReportHelper_manual = async function(pdfBuffer, reportId, reportMappingId){
   try{
        const db = await connectToMongoDB();
        const collection = db.collection("PDFReports");
       const pdfCollectionExists = await db.listCollections({ name: "PDFReports" }, { nameOnly: true }).hasNext();
        if (!pdfCollectionExists) {
        await db.createCollection("PDFReports");
        }
        const data = {
            reportId: reportId,
            reportMappingId: reportMappingId,
            createdBy: "User",
            pdfBuffer: pdfBuffer,
            createdAt: new Date(),
            updatedAt: new Date(),
        }
        const result = await collection.insertOne({ data });
        return result;
   } 
   catch(error){
    console.log('error in storing pdf data', error)
   }
}
const store_pdfReportHelper = async function(pdfBuffer, reportData){
   try{
        const db = await connectToMongoDB();
        const collection = db.collection("PDFReports");
        const pdfCollectionExists = await db.listCollections({ name: "PDFReports" }, { nameOnly: true }).hasNext();
        if (!pdfCollectionExists) {
        await db.createCollection("PDFReports");
        }
        const data = {
            reportId: reportData?.reportId,
            reportName: reportData?.reportName,
            appId: reportData?.appId,
            orgId: reportData?.orgId,
            pdfBuffer: pdfBuffer,
            createdBy: "System",
            createdAt: new Date(),
            updatedAt: new Date(),
        }
        const result = await collection.insertOne({ data });
        return result;
   } 
   catch(error){
    console.log('error in storing pdf data', error)
   }
}

async function generateSinglePdf(browser, reportData) {
    const page = await browser.newPage();

    try {
        const url = `${process.env.BASE_URL || 'http://localhost:4200'
            }/pages/report-pdf/${reportData?.appId}/${reportData?.orgId}/${reportData?.reportId}`;
        await page.goto(url, {
            waitUntil: "networkidle0",
        });
        const rawPdf = await page.pdf({
            format: "A4",
            printBackground: true,
            scale: 0.5,
            margin: {
                top: "10mm",
                bottom: "10mm",
                left: "10mm",
                right: "10mm",
            },
            displayHeaderFooter: true,
            headerTemplate: "<div></div>",
            footerTemplate: `
                <div style="font-size: 10px; text-align: center; width: 100%;">
                    Page <span class="pageNumber"></span> of <span class="totalPages"></span>
                </div>
            `
        });

        const base64 = Buffer.from(rawPdf).toString("base64");

        return await store_pdfReportHelper(base64, reportData);

    } finally {
       await page.close().catch(() => {}); 
    }
}
const auto_generate_pdfReport = async function(reportList) {
        const executablePath = getBrowserExecutablePath();
    const browser = await puppeteer.launch({
            executablePath: executablePath,
            headless: true,
            args: [
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-crash-reporter",
                "--disable-gpu",
                "--disable-dev-shm-usage",
                "--disable-software-rasterizer",
                "--remote-debugging-port=9222",
                "--disable-extensions",
                "--disable-background-networking",
                "--disable-sync",
                "--disable-default-apps",
                "--no-first-run",
                "--no-zygote",
            //     "--single-process",
            //    "--user-data-dir=C:/Users/Barani/AppData/Local/Temp/chrome-user-data",
                "--crash-dumps-dir=/tmp/crash-dumps", // Prevents database error
            ],
            env: {
                HOME: "/tmp" // Sets a writable home directory
            }
        });
    try{
        let result = {}
        
        const CONCURRENCY_LIMIT = 3;
        for (let i = 0; i < reportList.length; i += CONCURRENCY_LIMIT) {
            const batch = reportList.slice(i, i + CONCURRENCY_LIMIT);
                result = await Promise.all(
                batch.map(reportData =>
                    generateSinglePdf(browser, reportData).catch(err => ({ error: true, reportData }))
                )
                );
            }
        // return res.status(200).json({ message: "PDF stored successfully", data: result });
        }
        catch(error){
            console.log("error with pdf generation:", error);
            // res.status(500).json({error: "Failed to generate PDF", details: error.message});
        }finally {
                await browser.close().catch(() => {});
            }
}

const getReportsHistory = async function(req,res){
    try{
        const db = await connectToMongoDB();
        const {reportId} = req.query;
        const filters = { "data.reportId": reportId }
        const collectionName = process.env.PDF_REPORTS_COLLECTION || "PDFReports";
        // const result = await db.collection(collectionName).find(filters).toArray();
        const result = await db.collection(collectionName).find(filters).sort({ "data.updatedAt": -1 }).toArray();
        if (result) {
            return res.json({ token: '200', versionHistory: result });
        } else {
            return res.status(404).json({ error: 'report re-generation history not found' });
        }
    }
    catch(error){
        console.log('error in fetching re-generated reports history', error);
        res.status(500).json({error: "Failed to fetch re-generated reports history", details: error.message})
    }
}

async function sendEmail(req,res) {
  try {
    const email = req.body;
    const db = await connectToMongoDB();
    const collectionName = process.env.EMAIL_USER_COLLECTION;
    let result = await db.collection(collectionName).findOne({ key: "EMAIL_KEY" });

    if (!result) {
      console.warn("EMAIL_KEY not found → using first document in collection as fallback.");
      result = await db.collection(collectionName).findOne({});
    }

    if (!result) {
      throw new Error("No email configuration found in the database.");
    }

    const transporter = nodemailer.createTransport({
      host: 'exchange.aramco.com.sa',
      port: 25,
      secure: false,
      secureProtocol: 'TLSv1_2_method',
      pool: true,
      requireTLS: false,
      auth: { user: result.user, pass: result.pass },
      tls: { rejectUnauthorized: false, ignoreTLS: true }
    });

    const { html: processedHtml, cidAttachments } =
      await replacePlaceholdersWithCID(email.emailBody);

    const attachmentsArray = [];

    // Normal attachments
    if (email.attachments?.length) {
      for (const att of email.attachments) {
        const buf = await getAttachment(att.fileId);
        attachmentsArray.push({
          filename: att.filename,
          content: buf
        });
      }
    }

    attachmentsArray.push(...cidAttachments);

    // Add selected PDF reports
    if (email.selected_reports?.length) {
      for (const reportId of email.selected_reports) {
        const pdfBuffer = await fetchPdfReport(reportId)

        if (pdfBuffer) {
          attachmentsArray.push({
            filename: `report_${reportId}.pdf`,
            content: pdfBuffer,
            contentType: "application/pdf"
          });
        }
      }
    }
    const FALLBACK_EMAIL = process.env.FALLBACK_EMAIL || "fallback@aramco.com";

    let toEmails;

    if (email?.to && email.to.trim() !== "") {
      toEmails = processEmailAddresses(email.to);
    } else {
      console.warn("No email received from frontend → using fallback email");
      toEmails = [FALLBACK_EMAIL];
    }

    if (!toEmails || toEmails.length === 0) {
      throw new Error("No recipients found for email");
    }
    await transporter.sendMail({
      from: email.from || result.user,
      to: toEmails,
      subject: email.emailSubject,
      html: processedHtml,
      attachments: attachmentsArray
    });

    return res.status(200).json({ token: '200', response: 'Mail Sent Successfully' });

  } catch (error) {
    console.error("Error sending email:", error);
    throw error;
  }
}

// Fetch PDF report from database
async function fetchPdfReport(reportId) {
  try {
    const db = await connectToMongoDB();
    const pdfDoc = await db.collection(PDF_REPORTS_COLLECTION).findOne({ 
      "data.reportId": reportId 
    }, { sort: { updatedAt: -1 } });
    if (!pdfDoc) {
      console.warn(`PDF report not found: ${reportId}`);
      return null;
    }

    const pdfBuffer = pdfDoc.pdfBuffer || pdfDoc.data?.pdfBuffer;
    if (!pdfBuffer) {
      console.warn(`PDF buffer missing for report: ${reportId}`);
      return null;
    }

    // Strip data URL prefix if present
    let base64String = String(pdfBuffer).trim();
    const base64Prefix = base64String.indexOf('base64,');
    if (base64Prefix !== -1) {
      base64String = base64String.substring(base64Prefix + 7);
    }
    base64String = base64String.replace(/\s/g, '');

    return Buffer.from(base64String, 'base64');
  } catch (error) {
    console.error(`Error fetching PDF report ${reportId}:`, error);
    return null;
  }
}

async function replacePlaceholdersWithCID(emailBody) {
  if (!emailBody || typeof emailBody !== "string") return { html: emailBody, cidAttachments: [] };

  const regex = /{{REP@([^}]+)}}/g;
  const matches = [...emailBody.matchAll(regex)];

  const db = await connectToMongoDB();
  const collectionName = process.env.REPORT_IMAGE_COLLECTION;

  const cidAttachments = [];
  let html = emailBody;

  for (const match of matches) {
    const placeholder = match[0];
    const filename = match[1].trim();
    // console.log("Collection:", collectionName);
    // console.log(">>", JSON.stringify(filename), "<<");
    // const all = await db.collection(collectionName).find({}, { projection: { name: 1 } }).toArray();
    // console.log(all);
    // Find uploaded image by logical name or physical filename
    const record = await db.collection(collectionName).findOne({
      $or: [
        { name: filename },
        { "fileName.filename": filename }
      ]
    });

    //console.log(record);

    if (!record || !record.fileName?.fileId) {
      console.warn(`Placeholder not resolved: ${placeholder}`);
      continue;
    }

    const fileId = record.fileName.fileId;
    const realFilename = record.fileName.filename;

    // Generate unique CID
    const cid = (
      realFilename.replace(/\s+/g, "_").toLowerCase() +
      "_" +
      crypto.randomUUID()
    );

    // Replace placeholder with HTML img tag
    html = html.replace(
      placeholder,
      `<img src="cid:${cid}" width="250" style="display:block; border:0; outline:none;" />`
    );

    // Get actual file buffer from GridFS
    const buffer = await getReportImage(fileId);

    cidAttachments.push({
      cid,
      filename: realFilename,
      content: buffer
    });
  }

  return { html, cidAttachments };
}

// Helper function to process comma-separated email addresses
function processEmailAddresses(emailString) {
  if (!emailString) return undefined;
  return emailString.split(',').map(email => email.trim()).filter(email => email.length > 0);
}

export async function runReportsRegenerationProcess(reportData){
    try{
            await auto_generate_pdfReport(reportData)
    }
    catch(error){
        console.log('CRON ERROR', error)
    }
}

export default { generate_pdfReport, store_pdfReport,auto_generate_pdfReport, getReportsHistory, sendEmail };
