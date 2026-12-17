
import express from 'express'
import { addContext, getBot, renewBotApiKey, updateBot } from '../controllers/bot.controller.js'


const botRouter=express.Router()


botRouter.post('/revoke',express.json({ limit: '16kb' }) ,renewBotApiKey)
botRouter.post('/updateBot',express.json({ limit: '16kb' }) ,updateBot)
botRouter.post('/addContext',express.json({ limit: '16kb' }) ,addContext)
botRouter.get('/getBot',getBot)

export {botRouter}