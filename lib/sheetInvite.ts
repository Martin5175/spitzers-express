// The message that gets a new customer started with their own Jobs sheet.

/** app_settings key: "on" = this customer's sheet gets the pickup and the drop-off crossed out separately. */
export const crossByStopKey = (customerId: string) => `cross_by_stop:${customerId}`;

/** Turns the template's link into one that opens Google's "Make a copy" page. null = not a Google Sheets link. */
export function copyLink(url: string): string | null {
  const m = url.trim().match(/^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{20,})/);
  return m ? `https://docs.google.com/spreadsheets/d/${m[1]}/copy` : null;
}

export function inviteMessage(copyUrl: string, robot: string): string {
  return `Hi! You can now send us your deliveries in a Google Sheet. To set it up once, on a computer:

1. Open this link and click "Make a copy":
${copyUrl}

2. In your copy, click Share, add this email as an Editor, and click Send:
${robot}

3. Click "Copy link" and send the link back to me.

Then write your deliveries in the Jobs tab, one row for each. The "How to" tab explains every column. Please wait until I confirm it's connected. After that, Status will say Received when we have a delivery.

Thank you!
Spitzer's Express`;
}
