import express, { Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import { AuthRequest } from '../types';
import { canAccessTrip } from '../db/database';
import { getOnlineUserIdsForTrip } from '../websocket';
import {
  getUnreadCounts,
  markSeen,
  CollabChannel,
} from '../services/collabUnreadService';

const router = express.Router({ mergeParams: true });
const VALID_CHANNELS: CollabChannel[] = ['chat', 'notes', 'polls', 'stash'];

router.get('/unread', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const tripId = Number(req.params.tripId);
  if (!canAccessTrip(tripId, authReq.user.id)) return res.status(404).json({ error: 'Trip not found' });
  res.json(getUnreadCounts(tripId, authReq.user.id));
});

router.post('/unread/:channel/seen', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const tripId = Number(req.params.tripId);
  const channel = req.params.channel as CollabChannel;
  if (!VALID_CHANNELS.includes(channel)) return res.status(400).json({ error: 'Invalid channel' });
  if (!canAccessTrip(tripId, authReq.user.id)) return res.status(404).json({ error: 'Trip not found' });
  markSeen(tripId, authReq.user.id, channel);
  res.status(204).end();
});

router.get('/presence', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const tripId = Number(req.params.tripId);
  if (!canAccessTrip(tripId, authReq.user.id)) return res.status(404).json({ error: 'Trip not found' });
  res.json({ online: Array.from(getOnlineUserIdsForTrip(tripId)) });
});

export default router;
