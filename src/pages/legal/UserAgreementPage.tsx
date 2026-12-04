import LegalLayout, { LegalList, LegalSection } from './LegalLayout'

export default function UserAgreementPage() {
  return (
    <LegalLayout title="用户协议" updatedAt="2026年11月13日">
      <LegalSection title="一、协议的接受">
        <p>
          本协议是你与华祺云师AI（以下简称"本平台"）之间就使用本平台提供的备课、组卷、
          试卷与讲义等教学工具所订立的协议。勾选同意、注册账号或实际使用本平台服务，
          均视为你已阅读并接受本协议全部条款。
        </p>
      </LegalSection>

      <LegalSection title="二、账号与权限">
        <LegalList
          items={[
            '教师账号：拥有试卷上传、题库编辑、批量管理、组卷与讲义制作权限，并可查看自己的资源与使用记录。',
            '学生账号：仅拥有预览、收藏、作答与查看个人学习进度的权限，不可上传或编辑教学资源。',
            '账号所有权与使用责任由注册人承担，不得出借、转让或用于任何违反法律法规的用途。',
          ]}
        />
      </LegalSection>

      <LegalSection title="三、AI 生成内容的使用边界">
        <LegalList
          items={[
            '本平台的出题、批改、错因归因与学习规划等功能由人工智能生成，可能存在事实性或逻辑性偏差。',
            'AI 生成内容仅供教师备课参考，不能直接作为教学结论或学生唯一评价依据，请教师人工复核后再使用。',
            '本平台不对 AI 生成内容的正确性、适用性作保证；因直接采信 AI 输出造成的教学影响，由使用者自行承担。',
          ]}
        />
      </LegalSection>

      <LegalSection title="四、用户上传内容的权属">
        <LegalList
          items={[
            '你上传的试卷、讲义、辅导书等资源，知识产权仍归你或原权利人所有。',
            '你保证上传内容已获得必要授权，不侵犯任何第三方的著作权、商标权、肖像权或其他合法权益。',
            '上传内容经清洗处理后会进入平台资源库，供平台内教师按权限浏览、下载与组卷使用；详见《资源上传免责声明》。',
          ]}
        />
      </LegalSection>

      <LegalSection title="五、服务变更与终止">
        <LegalList
          items={[
            '本平台可能因系统升级、业务调整等原因变更或中止部分服务，并会尽力提前告知。',
            '你可以随时停止使用并申请删除账号；账号删除后，你上传的资源将按规则下架或匿名化处理。',
          ]}
        />
      </LegalSection>

      <LegalSection title="六、协议的修改">
        <p>
          我们可能根据业务发展修改本协议。修改后的协议将在本页面公示，
          继续使用本平台即视为接受修改内容。
        </p>
      </LegalSection>

      <LegalSection title="七、联系我们">
        <p>
          如对本协议有任何疑问，可通过站内反馈渠道与我们联系。
        </p>
      </LegalSection>
    </LegalLayout>
  )
}
