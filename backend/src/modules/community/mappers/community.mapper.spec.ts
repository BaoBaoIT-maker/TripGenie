import { PostModerationStatus } from '@prisma/client';
import {
  mapGroupSummary,
  mapItinerarySummary,
  mapPostView,
  type RawCommunityGroupRow,
  type RawCommunityPostRow,
  type RawItinerarySummaryRow,
} from './community.mapper';

describe('community.mapper bilingual serialization', () => {
  it('exposes areaName, areaNameVi, and areaTranslations on mapped itineraries', () => {
    const row = {
      id: 'itin-1',
      title: 'Khám phá Đà Lạt 3N2Đ',
      destination: 'Đà Lạt',
      areaId: 12,
      startDate: new Date('2026-10-01'),
      endDate: new Date('2026-10-03'),
      totalPlaces: 9,
      budgetLevel: 'MEDIUM',
      estimatedCost: 3500000,
      aiPreferences: { coverPhoto: 'https://example.com/dalat.jpg' },
      area: {
        name: 'Da Lat',
        nameVi: 'Đà Lạt',
        slug: 'da-lat',
        translations: { en: 'Da Lat', vi: 'Đà Lạt' },
      },
    } as unknown as RawItinerarySummaryRow;

    const mapped = mapItinerarySummary(row);

    expect(mapped).toMatchObject({
      areaId: 12,
      areaName: 'Da Lat',
      areaNameVi: 'Đà Lạt',
      areaSlug: 'da-lat',
      areaTranslations: { en: 'Da Lat', vi: 'Đà Lạt' },
      destination: 'Đà Lạt',
      coverPhoto: 'https://example.com/dalat.jpg',
    });
  });

  it('handles itineraries without a linked travel area gracefully', () => {
    const row = {
      id: 'itin-legacy',
      title: 'Legacy Da Nang Trip',
      destination: 'Da Nang',
      areaId: null,
      startDate: null,
      endDate: null,
      totalPlaces: 5,
      budgetLevel: null,
      estimatedCost: null,
      aiPreferences: null,
      area: null,
    } as unknown as RawItinerarySummaryRow;

    const mapped = mapItinerarySummary(row);

    expect(mapped).toMatchObject({
      areaId: null,
      areaName: null,
      areaNameVi: null,
      areaTranslations: null,
      destination: 'Da Nang',
    });
  });

  it('exposes group translations and subtitleTranslations in mapGroupSummary and mapPostView', () => {
    const groupRow = {
      id: 'grp-1',
      name: 'Săn Mây & Núi Rừng',
      slug: 'san-may-nui-rung',
      subtitle: 'Đà Lạt, Sa Pa, Tà Xùa, Hà Giang',
      translations: { vi: 'Săn Mây & Núi Rừng', en: 'Cloud Hunting & Highlands' },
      subtitleTranslations: {
        vi: 'Đà Lạt, Sa Pa, Tà Xùa, Hà Giang',
        en: 'Da Lat, Sa Pa, Ta Xua, Ha Giang',
      },
      description: null,
      iconUrl: null,
      coverUrl: null,
      isDefault: false,
      sortOrder: 1,
      postCount: 4,
    } as unknown as RawCommunityGroupRow;

    expect(mapGroupSummary(groupRow)).toMatchObject({
      translations: { vi: 'Săn Mây & Núi Rừng', en: 'Cloud Hunting & Highlands' },
      subtitleTranslations: {
        vi: 'Đà Lạt, Sa Pa, Tà Xùa, Hà Giang',
        en: 'Da Lat, Sa Pa, Ta Xua, Ha Giang',
      },
    });

    const postRow = {
      id: 'post-1',
      userId: 'user-1',
      groupId: 'grp-1',
      itineraryId: null,
      title: 'Morning Clouds',
      caption: null,
      mediaUrls: [],
      tags: [],
      likeCount: 0,
      commentCount: 0,
      cloneCount: 0,
      moderationStatus: PostModerationStatus.APPROVED,
      moderationNote: null,
      editedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      user: {
        id: 'user-1',
        username: 'alice',
        fullName: 'Alice',
        avatarUrl: null,
        bio: null,
        role: 'USER',
        isVerifiedCreator: false,
      },
      group: {
        id: 'grp-1',
        name: 'Săn Mây & Núi Rừng',
        slug: 'san-may-nui-rung',
        translations: { vi: 'Săn Mây & Núi Rừng', en: 'Cloud Hunting & Highlands' },
        iconUrl: null,
        isDefault: false,
      },
      itinerary: null,
      likes: [],
    } as unknown as RawCommunityPostRow;

    const postView = mapPostView(postRow);
    expect(postView.group?.translations).toEqual({
      vi: 'Săn Mây & Núi Rừng',
      en: 'Cloud Hunting & Highlands',
    });
  });
});
