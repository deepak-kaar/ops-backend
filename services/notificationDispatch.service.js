import { connectToMongoDB } from '../config/connection.js';
import axios from 'axios';
import dotenv from 'dotenv';
dotenv.config();

/**
 * Send flag notification by compiling a template and dispatching it.
 */
export async function sendFlagNotification(flag, phaseConfig, phase, event) {
    try {
        const db = await connectToMongoDB();
        const notificationCol = process.env.NOTIFICATION_COLLECTION || 'notifications';
        
        // STEP 1 — Fetch Notification Template
        // Phase config has notificationTemplateId
        const template = await db.collection(notificationCol).findOne({ 
            _id: phaseConfig.notificationTemplateId 
        });

        if (!template) {
            console.error(`[sendFlagNotification] Template not found for ID: ${phaseConfig.notificationTemplateId}`);
            return;
        }

        // STEP 2 — Inject Flag Message into Template (IN-MEMORY ONLY)
        const comments = flag.flagDesc || flag.message || '';
        
        const notificationPayload = {
            ...template,
            content: comments,
            subject: template.subject || template.notificationName || 'Flag Alert',
            flagId: flag._id,
            phase,
            sentAt: new Date()
        };

        // If the template uses placeholders like {{comments}} or {{flag_message}}, replace them:
        if (template.notificationBody) {
            let compiledBody = template.notificationBody;
            compiledBody = compiledBody.replace(/\{\{comments\}\}/g, comments);
            compiledBody = compiledBody.replace(/\{\{flagDesc\}\}/g, comments);
            compiledBody = compiledBody.replace(/\{\{flag_message\}\}/g, comments);
            compiledBody = compiledBody.replace(/\{\{flagName\}\}/g, flag.flagName || '');
            compiledBody = compiledBody.replace(/\{\{eventName\}\}/g, event.eventName || '');
            
            notificationPayload.content = compiledBody;
        }

        // STEP 3 — Resolve Target Recipients by Role
        const usersCol = process.env.USER_COLLECTION || 'users'; 
        const recipients = await db.collection(usersCol).find({ role: phaseConfig.targetRole }).project({ email: 1, name: 1, _id: 1 }).toArray();

        // STEP 4 — Send Notification Payload to Backend Notification Endpoint
        // We will call the internal endpoint using axios if it exists, or simulated here.
        // The prompt says "If no notification endpoint exists, build one: POST /api/notifications/send"
        // Let's create an internal function call here instead of axios to avoid network overhead, 
        // or just use axios pointing to localhost as requested.
        const port = process.env.PORT || 3000;
        const NotificationUrl = `http://localhost:${port}/api/notifications/send`;

        await axios.post(NotificationUrl, {
            templateId: phaseConfig.notificationTemplateId,
            recipients: recipients.map(u => ({ userId: u._id, email: u.email, name: u.name })),
            content: notificationPayload.content,
            subject: notificationPayload.subject,
            channels: notificationPayload.channels || template.channels || ['email'],
            metadata: {
                flagId: flag._id,
                flagName: flag.flagName || flag.name,
                flagMessage: flag.message,
                phase,
                eventId: event._id
            }
        });
        
    } catch (err) {
        console.error("[sendFlagNotification] Error sending notification:", err.message);
    }
}
