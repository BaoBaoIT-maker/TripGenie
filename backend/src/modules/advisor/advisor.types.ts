import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ADVISOR_CONSTANTS, AdvisorToolName } from './advisor.constants';

export class AdvisorChatDto {
  @IsString()
  @IsNotEmpty({ message: 'Nội dung tin nhắn không được để trống.' })
  @MaxLength(ADVISOR_CONSTANTS.MAX_MESSAGE_LENGTH, {
    message: `Tin nhắn tối đa ${ADVISOR_CONSTANTS.MAX_MESSAGE_LENGTH} ký tự.`,
  })
  message: string;

  @IsOptional()
  @IsUUID('4', { message: 'Mã phiên trò chuyện không hợp lệ.' })
  sessionId?: string;
}

export interface AdvisorPlaceSummary {
  id: string;
  name: string;
  address: string;
  city: string;
  categoryName: string;
  ratingAvg: number;
  reviewCount: number;
  priceLevel: string | null;
  primaryImage: string | null;
  latitude: number;
  longitude: number;
}

export interface AdvisorChatResponse {
  sessionId: string;
  reply: string;
  places: AdvisorPlaceSummary[];
}

export interface AdvisorSessionSummary {
  id: string;
  title: string;
  messageCount: number;
  updatedAt: Date;
}

export interface AdvisorMessageHistoryItem {
  id: string;
  sender: 'user' | 'agent';
  content: string;
  places?: AdvisorPlaceSummary[];
  createdAt: Date;
}

export interface ToolExecutionOutcome {
  toolResponsePayload: Record<string, unknown>;
  discoveredPlaces: AdvisorPlaceSummary[];
}

export type AdvisorStreamEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'status'; step: 'thinking' | 'tool'; toolName?: AdvisorToolName }
  | { type: 'places'; places: AdvisorPlaceSummary[] }
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      sessionId: string;
      reply: string;
      places: AdvisorPlaceSummary[];
    }
  | { type: 'error'; message: string };

export interface AdvisorChatStreamOptions {
  onEvent?: (event: AdvisorStreamEvent) => void;
  signal?: AbortSignal;
}
