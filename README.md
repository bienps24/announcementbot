# TG Anonymous Announcer

Privacy-safe Telegram anonymous announcement bot for Railway.

## Commands

/start - Check if bot is active  
/id - Get chat ID  
/status - Admin only  
/postnow - Admin only, force post now  

## Railway Variables

Required:

BOT_TOKEN  
ANNOUNCE_CHAT_ID  
ADMIN_IDS  
CONTROL_SECRET  

Recommended:

DATABASE_URL  
MIN_INTERVAL_MINUTES=10  
MAX_INTERVAL_MINUTES=60  
DELETE_OLD_MESSAGE=true  
DEMO_MODE=true  
PROTECT_CONTENT=true  
SILENT_MESSAGE=true  

## Notes

Add the bot as admin in your Telegram group/channel.

Required permissions:

- Send Messages
- Delete Messages

For channel:

- Post Messages
- Delete Messages
