// Yahoo Mail's two servers (D320), fixed in code: an app password goes to these and nowhere else, over TLS from the first
// byte with the certificate checked. Read from Yahoo's help page "IMAP server settings for Yahoo Mail" (SLN4075, SLN3697).
export interface MailServer {
  readonly host: string;
  readonly port: number;
}
export interface YahooServers {
  readonly imap: MailServer;
  readonly smtp: MailServer;
  /** Tests only: the certificate a made-up server on this computer is checked against, in place of the public ones. */
  readonly ca?: string;
}
export const YAHOO_SERVERS: YahooServers = Object.freeze({
  imap: Object.freeze({ host: "imap.mail.yahoo.com", port: 993 }),
  smtp: Object.freeze({ host: "smtp.mail.yahoo.com", port: 465 }),
});

/** A mailbox's address (its user name at both servers) and the app password made for Studio. Held for one piece of work, never logged. */
export interface YahooLogin {
  readonly address: string;
  readonly password: string;
}

/** One plain address: no name, space, quote or line break, so it can stand in a header and in an SMTP command as it is. */
export const PLAIN_ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,250}[A-Za-z0-9])?\.[A-Za-z]{2,63}$/;
