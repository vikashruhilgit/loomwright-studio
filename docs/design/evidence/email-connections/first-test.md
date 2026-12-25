# Your first Gmail test

About ten minutes. Use your own personal Gmail, never the work mailbox. Studio can't delete or forward anything, and it sends only an email you have just approved.

The words on Google's pages come from its published guide; nobody here has seen the live page. If something reads differently, stop and say what it shows.

## Connect

1. In Studio, open **Integrations**, choose **Gmail** and press **Connect Gmail**. You see three steps.
2. Press **Open Google's page**. Your browser opens. Check the round picture at the top right: it must be your personal Gmail. Switch there if it isn't.
3. On that page:
   - Give the key a name, such as **LW Studio**.
   - Leave **Use this client for an AI-powered agent** ticked.
   - Accept Google's terms, then press **Continue**.
   - Leave the page open. It shows a **client ID** and a **client secret**. Google shows the secret only once.
4. Back in Studio, press **I have both values**. Paste the client ID and the client secret into their fields, and nowhere else: not in a chat, a note or an email.
5. Press **Continue to Google**. Choose the same Gmail, leave both permissions ticked, and allow.
6. Come back to Studio. Gmail should read **Connected**, with your address under its name and nothing ticked.

Google keeps the key in a small private project in your account. You don't need to open it.

## Try it

7. Tick **Search and read email** and **Write drafts** for Wright.
8. Start a **new** chat with Wright, so the ticks count. Ask it to find an email you know is there and say what it's about.
9. Ask it to write a draft reply to that email. Look in Gmail's **Drafts** folder: the draft is there, and nothing was sent.
10. Attach any file to that draft in Gmail, then ask Wright to change the draft. It should say it can't.

## Later the same day

11. Let the Mac sleep for more than an hour, wake it, and ask Wright to search again. It should just work, without asking you to reconnect.

## Sending: the second check

About five minutes. Do it only once steps 1 to 10 worked.

12. In **Integrations**, **Gmail**, tick **Send email** for Wright. Press **Continue to Google**, choose the same Gmail and leave every permission ticked. Back in Studio the box is ticked.
13. Start a **new** chat. Ask Wright to draft a short email **to your own address** and send it.
14. A card shows who it goes to, the subject and the whole text. Nothing has been sent yet. Press **Send**.
15. The card should turn to **Email sent**. In Gmail's **Sent** folder it is there once.
16. Do the same with an email to a second address of yours, or to someone who expects it. After **Send**, a second card should appear: **Gmail asks you too**. That is Google's own question. Press **Allow once**, then check **Sent** again.
17. Ask for one more and press **Don't send**. Nothing is sent, and the draft stays in Drafts.

If a card says **Studio can't tell if this was sent**, look in Sent first, then answer what you see.

## If something goes wrong

| What you see | What to do |
|---|---|
| Google says the app or account isn't allowed | Check you chose the account you made the key with |
| "Google didn't accept the client secret" | Paste it again. If Google's page is closed, make a new secret there |
| "… wasn't allowed" | Try again and leave every box ticked |
| Anything else | Say the exact words on the screen, never the client secret |

## To undo it all

Press **Disconnect** in Studio. That clears the ticks, deletes the key from this Mac and ends the sign-in at Google. Drafts stay in your mailbox.
