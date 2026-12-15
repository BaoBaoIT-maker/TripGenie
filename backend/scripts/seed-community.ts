import * as crypto from 'crypto';
import * as bcrypt from 'bcrypt';
import { NestFactory } from '@nestjs/core';
import { AuthProvider, ItineraryStatus, UserRole } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import {
  BudgetLevelEnum,
  GenerateItineraryDto,
  IntracityModeEnum,
  TransitModeEnum,
  TravelPaceEnum,
} from '../src/modules/itineraries/dto/generate-itinerary.dto';
import { ItineraryPlannerService } from '../src/modules/itineraries/services/itinerary-planner.service';

interface CreatorSeedSpec {
  email: string;
  username: string;
  fullName: string;
  avatarUrl: string;
  bio: string;
  itineraryDto: GenerateItineraryDto;
}

const CREATOR_SEEDS: readonly CreatorSeedSpec[] = [
  {
    email: 'thutrang.travel@gmail.com',
    username: 'thutrang.travel',
    fullName: 'Thu Trang',
    avatarUrl:
      'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=200&auto=format&fit=crop&q=80',
    bio: 'Thổ địa săn mây Tây Bắc & Đà Lạt, thích lịch trình chậm rãi ngắm bình minh.',
    itineraryDto: {
      originCity: 'TP. Hồ Chí Minh',
      destinationCity: 'Đà Lạt',
      startDate: '2026-12-20',
      endDate: '2026-12-22',
      budgetLevel: BudgetLevelEnum.MEDIUM,
      transitMode: TransitModeEnum.SLEEPER_BUS,
      intracityMode: IntracityModeEnum.MOTORBIKE_RENTAL,
      pace: TravelPaceEnum.RELAXED,
      travelStyles: ['NATURE', 'RELAXATION', 'PHOTOGRAPHY'],
      partySize: 2,
    },
  },
  {
    email: 'hoanglong.danang@gmail.com',
    username: 'hoanglong.danang',
    fullName: 'Hoàng Long',
    avatarUrl:
      'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=200&auto=format&fit=crop&q=80',
    bio: 'Local guide miền Trung — Đà Nẵng, Hội An, Huế.',
    itineraryDto: {
      originCity: 'TP. Hồ Chí Minh',
      destinationCity: 'Đà Nẵng',
      startDate: '2026-12-24',
      endDate: '2026-12-26',
      budgetLevel: BudgetLevelEnum.MEDIUM,
      transitMode: TransitModeEnum.FLIGHT,
      intracityMode: IntracityModeEnum.MOTORBIKE_RENTAL,
      pace: TravelPaceEnum.BALANCED,
      travelStyles: ['CULTURE', 'SIGHTSEEING', 'FOOD'],
      partySize: 2,
    },
  },
  {
    email: 'minhtuan.wander@gmail.com',
    username: 'minhtuan.wander',
    fullName: 'Minh Tuấn',
    avatarUrl:
      'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=200&auto=format&fit=crop&q=80',
    bio: 'Đam mê biển đảo, glamping & các cung đường chữa lành.',
    itineraryDto: {
      originCity: 'TP. Hồ Chí Minh',
      destinationCity: 'Phú Quốc',
      startDate: '2026-12-27',
      endDate: '2026-12-29',
      budgetLevel: BudgetLevelEnum.HIGH,
      transitMode: TransitModeEnum.FLIGHT,
      intracityMode: IntracityModeEnum.TAXI_CAR,
      pace: TravelPaceEnum.RELAXED,
      travelStyles: ['BEACH', 'RELAXATION', 'NATURE'],
      partySize: 2,
    },
  },
  {
    email: 'quynhanh.foodie@gmail.com',
    username: 'quynhanh.foodie',
    fullName: 'Quỳnh Anh',
    avatarUrl:
      'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=200&auto=format&fit=crop&q=80',
    bio: 'Food blogger bản địa — săn quán ngon ngõ ngách khắp 3 miền.',
    itineraryDto: {
      originCity: 'Hà Nội',
      destinationCity: 'Thành phố Hồ Chí Minh',
      startDate: '2026-12-21',
      endDate: '2026-12-22',
      budgetLevel: BudgetLevelEnum.MEDIUM,
      transitMode: TransitModeEnum.FLIGHT,
      intracityMode: IntracityModeEnum.GRAB_BIKE,
      pace: TravelPaceEnum.BALANCED,
      travelStyles: ['FOOD', 'CULTURE', 'NIGHTLIFE'],
      partySize: 2,
    },
  },
];

const GROUP_SEEDS = [
  {
    name: 'Cộng đồng chung TripGenie',
    slug: 'cong-dong-chung',
    subtitle: 'Sảnh chung • Mọi hành trình & chia sẻ',
    translations: {
      vi: 'Cộng đồng chung TripGenie',
      en: 'TripGenie General Community',
    },
    subtitleTranslations: {
      vi: 'Sảnh chung • Mọi hành trình & chia sẻ',
      en: 'Main Hall • All trips & stories',
    },
    description:
      'Không gian chung dành cho tất cả thành viên TripGenie chia sẻ kinh nghiệm, lịch trình và hỏi đáp du lịch.',
    iconUrl:
      'https://images.unsplash.com/photo-1488646953014-85cb44e25828?w=160&auto=format&fit=crop&q=80',
    coverUrl:
      'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?w=1200&auto=format&fit=crop&q=80',
    isDefault: true,
    sortOrder: 0,
  },
  {
    name: 'Săn Mây & Núi Rừng',
    slug: 'san-may-nui-rung',
    subtitle: 'Đà Lạt, Sa Pa, Tà Xùa, Hà Giang',
    translations: {
      vi: 'Săn Mây & Núi Rừng',
      en: 'Cloud Hunting & Highlands',
    },
    subtitleTranslations: {
      vi: 'Đà Lạt, Sa Pa, Tà Xùa, Hà Giang',
      en: 'Da Lat, Sa Pa, Ta Xua, Ha Giang',
    },
    description:
      'Hội đam mê săn mây đón bình minh, chinh phục đèo cao và ngắm cảnh sắc thiên nhiên đại ngàn.',
    iconUrl:
      'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=160&auto=format&fit=crop&q=80',
    coverUrl:
      'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=1200&auto=format&fit=crop&q=80',
    isDefault: false,
    sortOrder: 1,
  },
  {
    name: 'Food Tour Địa Phương',
    slug: 'food-tour-dia-phuong',
    subtitle: 'Hải Phòng, Huế, Hội An, Sài Gòn',
    translations: {
      vi: 'Food Tour Địa Phương',
      en: 'Local Food Tours',
    },
    subtitleTranslations: {
      vi: 'Hải Phòng, Huế, Hội An, Sài Gòn',
      en: 'Hai Phong, Hue, Hoi An, Saigon',
    },
    description:
      'Review quán ngon bản địa, đặc sản ngõ ngách và bản đồ ẩm thực chuẩn vị thổ địa.',
    iconUrl:
      'https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=160&auto=format&fit=crop&q=80',
    coverUrl:
      'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=1200&auto=format&fit=crop&q=80',
    isDefault: false,
    sortOrder: 2,
  },
  {
    name: 'Biển Đảo & Resort',
    slug: 'bien-dao-resort',
    subtitle: 'Phú Quốc, Nha Trang, Đà Nẵng, Quy Nhơn',
    translations: {
      vi: 'Biển Đảo & Resort',
      en: 'Islands & Resorts',
    },
    subtitleTranslations: {
      vi: 'Phú Quốc, Nha Trang, Đà Nẵng, Quy Nhơn',
      en: 'Phu Quoc, Nha Trang, Da Nang, Quy Nhon',
    },
    description:
      'Chia sẻ kinh nghiệm nghỉ dưỡng resort, lặn ngắm san hô và khám phá các hòn đảo đẹp nhất Việt Nam.',
    iconUrl:
      'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=160&auto=format&fit=crop&q=80',
    coverUrl:
      'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=1200&auto=format&fit=crop&q=80',
    isDefault: false,
    sortOrder: 3,
  },
  {
    name: 'Cắm Trại & Chữa Lành',
    slug: 'cam-trai-chua-lanh',
    subtitle: 'Hồ Trị An, Măng Đen, Bảo Lộc',
    translations: {
      vi: 'Cắm Trại & Chữa Lành',
      en: 'Camping & Wellness',
    },
    subtitleTranslations: {
      vi: 'Hồ Trị An, Măng Đen, Bảo Lộc',
      en: 'Tri An Lake, Mang Den, Bao Loc',
    },
    description:
      'Cộng đồng yêu thích glamping, cắm trại ven hồ, trekking nhẹ nhàng và du lịch chữa lành cuối tuần.',
    iconUrl:
      'https://images.unsplash.com/photo-1504280390367-361c6d9f38f4?w=160&auto=format&fit=crop&q=80',
    coverUrl:
      'https://images.unsplash.com/photo-1504280390367-361c6d9f38f4?w=1200&auto=format&fit=crop&q=80',
    isDefault: false,
    sortOrder: 4,
  },
] as const;

async function upsertSeedUser(
  prisma: PrismaService,
  spec: {
    email: string;
    username: string;
    fullName: string;
    role: UserRole;
    avatarUrl?: string;
    bio?: string;
    passwordHash: string;
  },
): Promise<string> {
  const existing = await prisma.user.findFirst({
    where: { email: spec.email, deletedAt: null },
    select: { id: true },
  });

  if (existing) {
    await prisma.user.update({
      where: { id: existing.id },
      data: {
        username: spec.username,
        fullName: spec.fullName,
        role: spec.role,
        avatarUrl: spec.avatarUrl,
        bio: spec.bio,
        isActive: true,
        isVerified: true,
        isVerifiedCreator: true,
      },
    });
    return existing.id;
  }

  const created = await prisma.user.create({
    data: {
      email: spec.email,
      username: spec.username,
      fullName: spec.fullName,
      passwordHash: spec.passwordHash,
      role: spec.role,
      avatarUrl: spec.avatarUrl,
      bio: spec.bio,
      isActive: true,
      isVerified: true,
      isVerifiedCreator: true,
      verifiedAt: new Date(),
      identities: {
        create: {
          provider: AuthProvider.LOCAL,
          providerUserId: spec.email,
          canSignIn: true,
        },
      },
    },
    select: { id: true },
  });

  return created.id;
}

async function bootstrap() {
  const forceRegen = process.argv.includes('--force');
  console.log('====================================================');
  console.log('  TRIPGENIE: SEED COMMUNITY WITH REAL AI PLANNER');
  console.log(`  forceRegen=${forceRegen}`);
  console.log('====================================================');

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['warn', 'error'],
  });

  const prisma = app.get(PrismaService);
  const plannerService = app.get(ItineraryPlannerService);

  try {
    const rawPassword =
      process.env.SEED_DEFAULT_PASSWORD ||
      crypto.randomBytes(18).toString('base64url');
    const passwordHash = await bcrypt.hash(rawPassword, 10);

    const adminEmail =
      process.env.SEED_ADMIN_EMAIL || 'admin@tripgenie.vn';
    const adminId = await upsertSeedUser(prisma, {
      email: adminEmail,
      username: 'tripgenie.admin',
      fullName: 'TripGenie Admin',
      role: UserRole.ADMIN,
      bio: 'Quản trị viên hệ thống TripGenie',
      passwordHash,
    });
    console.log(`Admin ready: ${adminEmail} (${adminId})`);

    // 1. Upsert 4 verified travel creators & generate real itineraries via ItineraryPlannerService
    const userByEmail = new Map<string, string>();
    const itineraryByEmail = new Map<string, string>();

    for (const spec of CREATOR_SEEDS) {
      const userId = await upsertSeedUser(prisma, {
        email: spec.email,
        username: spec.username,
        fullName: spec.fullName,
        role: UserRole.USER,
        avatarUrl: spec.avatarUrl,
        bio: spec.bio,
        passwordHash,
      });
      userByEmail.set(spec.email, userId);

      const existingItin = forceRegen
        ? null
        : await prisma.itinerary.findFirst({
            where: {
              creatorId: userId,
              destination: spec.itineraryDto.destinationCity,
              deletedAt: null,
              isPublic: true,
            },
            select: { id: true, title: true, totalPlaces: true },
          });

      if (existingItin && existingItin.totalPlaces > 0) {
        itineraryByEmail.set(spec.email, existingItin.id);
        console.log(
          `[SKIP] Existing itinerary for ${spec.username}: "${existingItin.title}" (${existingItin.totalPlaces} stops)`,
        );
        continue;
      }

      console.log(
        `[GEN] Generating real itinerary for ${spec.username} -> ${spec.itineraryDto.destinationCity}...`,
      );
      const generated = await plannerService.generateItinerary(
        spec.itineraryDto,
        userId,
        'vi',
      );
      await prisma.itinerary.update({
        where: { id: generated.id },
        data: {
          status: ItineraryStatus.PUBLISHED,
          isPublic: true,
        },
      });
      itineraryByEmail.set(spec.email, generated.id);
      const stopCount = generated.days.reduce(
        (sum, d) => sum + d.activities.length,
        0,
      );
      console.log(
        `  OK: "${generated.title}" (${generated.totalDays} days, ${stopCount} stops, budget=${generated.budgetBreakdown?.totalEstimated ?? 0}đ)`,
      );
    }

    // 2. Upsert 5 community groups
    const groupBySlug = new Map<string, string>();
    for (const g of GROUP_SEEDS) {
      const grp = await prisma.communityGroup.upsert({
        where: { slug: g.slug },
        create: {
          name: g.name,
          slug: g.slug,
          subtitle: g.subtitle,
          description: g.description,
          iconUrl: g.iconUrl,
          coverUrl: g.coverUrl,
          isDefault: g.isDefault,
          isActive: true,
          sortOrder: g.sortOrder,
          createdBy: adminId,
          translations: g.translations,
          subtitleTranslations: g.subtitleTranslations,
        },
        update: {
          name: g.name,
          subtitle: g.subtitle,
          description: g.description,
          iconUrl: g.iconUrl,
          coverUrl: g.coverUrl,
          isDefault: g.isDefault,
          isActive: true,
          sortOrder: g.sortOrder,
          translations: g.translations,
          subtitleTranslations: g.subtitleTranslations,
        },
        select: { id: true, slug: true },
      });
      groupBySlug.set(grp.slug, grp.id);
    }
    console.log(`Groups ready: ${groupBySlug.size}`);

    // 3. Replace seed posts from these 4 creators cleanly and attach real generated itineraries
    const creatorIds = Array.from(userByEmail.values());
    await prisma.communityPost.deleteMany({
      where: { userId: { in: creatorIds } },
    });

    const postsData = [
      {
        userId: userByEmail.get('thutrang.travel@gmail.com')!,
        itineraryId: itineraryByEmail.get('thutrang.travel@gmail.com') ?? null,
        groupId: groupBySlug.get('san-may-nui-rung')!,
        title:
          'Đà Lạt 3N2Đ những ngày chớm đông: Đồi chè Cầu Đất, Hồ Tuyền Lâm & lịch trình chi tiết',
        caption:
          'Chia sẻ cùng cả nhà lịch trình Đà Lạt 3N2Đ nhịp độ thư thả cực hợp cho cặp đôi hoặc nhóm bạn. Sáng săn mây ngắm rừng thông, trưa ghé quán bản địa và chiều dạo hồ. Mình đã đính kèm toàn bộ lộ trình thực tế để mọi người bấm nhân bản đi ngay!',
        mediaUrls: [
          'https://images.unsplash.com/photo-1448375240586-882707db888b?w=1200&auto=format&fit=crop&q=80',
          'https://images.unsplash.com/photo-1589308078059-be1415eab4c3?w=1200&auto=format&fit=crop&q=80',
        ],
        tags: ['#dalat', '#sanmay', '#hotuyenlam', '#lichtrinh'],
        likeCount: 78,
        cloneCount: 18,
        comments: [
          {
            email: 'hoanglong.danang@gmail.com',
            content:
              'Lịch trình sắp xếp rất vừa sức, không bị chạy sô. Cảm ơn Trang đã chia sẻ!',
          },
          {
            email: 'thutrang.travel@gmail.com',
            content:
              'Mọi người bấm nhân bản về rồi chỉnh lại điểm xuất phát theo vị trí của mình nhé!',
          },
        ],
      },
      {
        userId: userByEmail.get('hoanglong.danang@gmail.com')!,
        itineraryId: itineraryByEmail.get('hoanglong.danang@gmail.com') ?? null,
        groupId: groupBySlug.get('bien-dao-resort')!,
        title:
          'Cẩm nang Đà Nẵng 3N2Đ: Từ bán đảo Sơn Trà đến Bà Nà Hills & hải sản bản địa',
        caption:
          'Tổng hợp hành trình 3N2Đ tối ưu theo từng cụm khu vực ở Đà Nẵng để không phải chạy ngược đường. Đã tính sẵn vé máy bay khứ hồi, khách sạn trung tâm và từng điểm ăn chơi kèm dự toán ngân sách minh bạch.',
        mediaUrls: [
          'https://images.unsplash.com/photo-1559592413-7cec4d0cae2b?w=1200&auto=format&fit=crop&q=80',
          'https://images.unsplash.com/photo-1583417319070-4a69db38a482?w=1200&auto=format&fit=crop&q=80',
        ],
        tags: ['#danang', '#banahills', '#sontra', '#tripgenie'],
        likeCount: 96,
        cloneCount: 24,
        comments: [
          {
            email: 'minhtuan.wander@gmail.com',
            content:
              'Đúng lịch trình mình đang cần cho chuyến đi cuối năm, đã bấm nhân bản về rồi!',
          },
          {
            email: 'quynhanh.foodie@gmail.com',
            content:
              'Mấy quán hải sản và đặc sản miền Trung trong lịch trình đều chuẩn vị lắm nha!',
          },
        ],
      },
      {
        userId: userByEmail.get('minhtuan.wander@gmail.com')!,
        itineraryId: itineraryByEmail.get('minhtuan.wander@gmail.com') ?? null,
        groupId: groupBySlug.get('bien-dao-resort')!,
        title:
          'Nghỉ dưỡng Phú Quốc 3N2Đ: Lịch trình biển đảo cân bằng & ngắm hoàng hôn Nam Đảo',
        caption:
          'Phú Quốc mùa khô biển êm như gương! Lịch trình này được tối ưu gọn quanh khách sạn trung tâm để sáng đi biển, chiều đón hoàng hôn và tối dạo chợ đêm không bị quá mệt.',
        mediaUrls: [
          'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=1200&auto=format&fit=crop&q=80',
          'https://images.unsplash.com/photo-1544551763-46a013bb70d5?w=1200&auto=format&fit=crop&q=80',
        ],
        tags: ['#phuquoc', '#biendao', '#nghiduong', '#sunset'],
        likeCount: 64,
        cloneCount: 15,
        comments: [
          {
            email: 'thutrang.travel@gmail.com',
            content: 'Hoàng hôn Phú Quốc góc nào cũng mê ly luôn Tuấn ơi!',
          },
        ],
      },
      {
        userId: userByEmail.get('quynhanh.foodie@gmail.com')!,
        itineraryId: itineraryByEmail.get('quynhanh.foodie@gmail.com') ?? null,
        groupId: groupBySlug.get('food-tour-dia-phuong')!,
        title:
          'Food tour Sài Gòn 2N1Đ cuối tuần: Ăn sạch quận trung tâm & café view đẹp',
        caption:
          'Cuối tuần bay nhanh từ Hà Nội vào TP.HCM chỉ để ăn và khám phá các góc phố cổ kính xen hiện đại. Toàn bộ quán ăn và điểm check-in đã được gom cụm theo bán kính ngắn để đi GrabBike cực tiện.',
        mediaUrls: [
          'https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=1200&auto=format&fit=crop&q=80',
          'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=1200&auto=format&fit=crop&q=80',
        ],
        tags: ['#saigon', '#foodtour', '#hochiminh', '#cuoituan'],
        likeCount: 82,
        cloneCount: 21,
        comments: [
          {
            email: 'hoanglong.danang@gmail.com',
            content: 'Quỳnh Anh lên list ăn uống lúc nào cũng chất lượng!',
          },
        ],
      },
      {
        userId: userByEmail.get('minhtuan.wander@gmail.com')!,
        itineraryId: null,
        groupId: groupBySlug.get('cam-trai-chua-lanh')!,
        title:
          'Rời phố về rừng: Cuối tuần cắm trại ven hồ Trị An, đốt lửa trại và ngắm bầu trời sao',
        caption:
          'Tạm gác lại deadline và tiếng còi xe, nhóm mình vừa có 2 ngày cắm trại cực chill bên bờ hồ Trị An. Buổi chiều dựng lều đón gió mát lộng, tối quây quần bên bếp lửa nạp lại trọn vẹn năng lượng.',
        mediaUrls: [
          'https://images.unsplash.com/photo-1504280390367-361c6d9f38f4?w=1200&auto=format&fit=crop&q=80',
        ],
        tags: ['#camping', '#chualanh', '#hotrian'],
        likeCount: 42,
        cloneCount: 0,
        comments: [
          {
            email: 'thutrang.travel@gmail.com',
            content: 'Hồ Trị An cuối tuần đi đổi gió rất hợp luôn!',
          },
        ],
      },
      {
        userId: userByEmail.get('thutrang.travel@gmail.com')!,
        itineraryId: null,
        groupId: groupBySlug.get('cong-dong-chung')!,
        title:
          'Ninh Bình non nước kỳ vĩ: Xuôi dòng Tràng An xuyên hang động & đón hoàng hôn Hang Múa',
        caption:
          'Nếu hỏi nơi nào ở miền Bắc non nước hữu tình nhất, mình xin bầu một phiếu cho Ninh Bình! Thuyền nhẹ trôi trên dòng sông xanh biếc, leo gần 500 bậc đá lên đỉnh Hang Múa ngắm trọn thung lũng Tam Cốc.',
        mediaUrls: [
          'https://images.unsplash.com/photo-1528127269322-539801943592?w=1200&auto=format&fit=crop&q=80',
        ],
        tags: ['#ninhbinh', '#trangan', '#hangmua'],
        likeCount: 67,
        cloneCount: 0,
        comments: [],
      },
    ];

    for (const post of postsData) {
      const createdPost = await prisma.communityPost.create({
        data: {
          userId: post.userId,
          itineraryId: post.itineraryId,
          groupId: post.groupId,
          title: post.title,
          caption: post.caption,
          mediaUrls: post.mediaUrls,
          tags: post.tags,
          likeCount: post.likeCount,
          commentCount: post.comments.length,
          cloneCount: post.cloneCount,
          moderationStatus: 'APPROVED',
        },
        select: { id: true },
      });

      for (const c of post.comments) {
        const commenterId = userByEmail.get(c.email);
        if (commenterId) {
          await prisma.postComment.create({
            data: {
              postId: createdPost.id,
              userId: commenterId,
              content: c.content,
            },
          });
        }
      }
    }

    // 4. Sync post_count for all community_groups
    await prisma.$executeRaw`
      UPDATE community_groups cg
      SET post_count = CASE
        WHEN cg.is_default = true THEN (
          SELECT COUNT(*)::int FROM community_posts cp
          WHERE cp.deleted_at IS NULL AND cp.moderation_status = 'APPROVED'
        )
        ELSE (
          SELECT COUNT(*)::int FROM community_posts cp
          WHERE cp.group_id = cg.id AND cp.deleted_at IS NULL AND cp.moderation_status = 'APPROVED'
        )
      END;
    `;

    console.log(
      `Seeded ${postsData.length} community posts (${itineraryByEmail.size} with real generated itineraries).`,
    );
  } finally {
    await app.close();
  }
}

bootstrap()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Community seeding failed:', err);
    process.exit(1);
  });
