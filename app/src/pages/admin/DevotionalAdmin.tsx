        {(isSuperAdmin || user?.role === 'elevated_admin') && (
          <TabsContent value="teacher-assignment">
            <Suspense fallback={<div className="py-8 text-center text-sm text-zinc-400">Loading...</div>}>
              <TeacherAssignmentAdmin />
            </Suspense>
          </TabsContent>
        )}
